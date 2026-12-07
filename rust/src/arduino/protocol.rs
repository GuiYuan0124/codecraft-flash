use super::Board;
use crate::{error, monitor};
use anyhow::{ensure, Result};
use std::{
    io::{ErrorKind, Read, Write},
    time::{Duration, Instant},
};

pub(super) struct Loader<'a, P> {
    pub board: Board,
    pub port: &'a mut P,
}

impl<P: Read + Write> Loader<'_, P> {
    fn read(&mut self, dst: &mut [u8]) -> Result<()> {
        let deadline = Instant::now() + Duration::from_secs(3);
        let mut left = dst;
        while !left.is_empty() {
            monitor::poll()?;
            ensure!(Instant::now() < deadline, error::TIMEOUT.failure());
            match self.port.read(left) {
                Ok(n) => left = &mut left[n..],
                Err(e) if matches!(e.kind(), ErrorKind::TimedOut | ErrorKind::Interrupted) => {
                    continue
                }
                Err(e) => return Err(e.into()),
            }
        }
        Ok(())
    }
    fn send(&mut self, data: &[u8]) -> Result<()> {
        monitor::poll()?;
        self.port.write_all(data)?;
        Ok(())
    }
    fn expect(&mut self, expected: &[u8]) -> Result<()> {
        let mut received = vec![0; expected.len()];
        self.read(&mut received)?;
        ensure!(received == expected, error::PROTOCOL.failure());
        Ok(())
    }

    // Arduino AVR 1.8.8 optiboot/stk500.h and optiboot.c: INSYNC, data, OK.
    fn avr(&mut self, mut command: Vec<u8>, result: &mut [u8]) -> Result<()> {
        command.push(0x20);
        self.send(&command)?;
        self.expect(&[0x14])?;
        self.read(result)?;
        self.expect(&[0x10])
    }
    fn load_avr_address(&mut self, address: usize) -> Result<()> {
        let word = (address / 2) as u16;
        self.avr(vec![0x55, word as u8, (word >> 8) as u8], &mut [])
    }
    pub fn identify(&mut self) -> Result<()> {
        match self.board {
            Board::Grove => {
                self.avr(vec![0x30], &mut [])?;
                let mut signature = [0; 3];
                self.avr(vec![0x75], &mut signature)?;
                ensure!(signature == [0x1e, 0x95, 0x0f], error::ARD_CHIP.failure());
            }
            Board::Wio => {
                // Seeed uf2-samdx1 d73dd64 embeds sizeof(fullVersion), including NUL.
                self.send(b"V#")?;
                let mut version = Vec::new();
                for _ in 0..96 {
                    let mut b = [0];
                    self.read(&mut b)?;
                    if b[0] == 0 {
                        break;
                    }
                    version.push(b[0]);
                }
                ensure!(
                    version.ends_with(b"\n\r")
                        && version.windows(13).any(|s| s == b"[Arduino:XYZ]"),
                    error::ARD_CHIP.failure()
                );
                self.send(b"w41002018,4#")?;
                let mut id = [0; 4];
                self.read(&mut id)?;
                ensure!(
                    u32::from_le_bytes(id) & 0xffff00ff == 0x60060001,
                    error::ARD_CHIP.failure()
                );
            }
        }
        Ok(())
    }
    pub fn read_block(&mut self, address: usize, bytes: &mut [u8]) -> Result<()> {
        match self.board {
            Board::Grove => {
                self.load_avr_address(address)?;
                self.avr(vec![0x74, 0, bytes.len() as u8, b'F'], bytes)
            }
            Board::Wio => {
                // Seeed uf2-samdx1 d73dd64 USB_WriteCore uses SRAM for USB DMA.
                // Flash replies shorter than 64 bytes are copied through its SRAM cache.
                // Batch monitor commands to avoid a host/worker round trip per reply.
                const READ_BYTES: usize = 63;
                const BATCH_BYTES: usize = 32 * READ_BYTES;
                for (index, batch) in bytes.chunks_mut(BATCH_BYTES).enumerate() {
                    let start = address + index * BATCH_BYTES;
                    let mut commands = String::new();
                    for offset in (0..batch.len()).step_by(READ_BYTES) {
                        use std::fmt::Write;
                        let count = (batch.len() - offset).min(READ_BYTES);
                        write!(commands, "R{:08X},{count:08X}#", start + offset)?;
                    }
                    self.send(commands.as_bytes())?;
                    self.read(batch)?;
                }
                Ok(())
            }
        }
    }
    // SAMD51 NVMCTRL registers, erase command and readiness/error flags from
    // BOSSA D5xNvmFlash.cpp. Never issue X (erase to end of flash).
    fn halfword(&mut self, reg: u32) -> Result<u16> {
        self.send(format!("h{reg:08X},2#").as_bytes())?;
        let mut v = [0; 2];
        self.read(&mut v)?;
        Ok(u16::from_le_bytes(v))
    }
    fn ready(&mut self) -> Result<()> {
        let deadline = Instant::now() + Duration::from_secs(3);
        while self.halfword(0x41004012)? & 1 == 0 {
            ensure!(Instant::now() < deadline, error::TIMEOUT.failure())
        }
        Ok(())
    }
    fn flash_status(&mut self) -> Result<()> {
        self.ready()?;
        ensure!(
            self.halfword(0x41004010)? & 0xce == 0,
            error::REJECTED.failure()
        );
        Ok(())
    }
    pub fn write_block(&mut self, address: usize, bytes: &[u8]) -> Result<()> {
        match self.board {
            Board::Grove => {
                self.load_avr_address(address)?;
                let mut command = vec![0x64, 0, 128, b'F'];
                command.extend_from_slice(bytes);
                self.avr(command, &mut [])
            }
            Board::Wio => {
                // BOSSA Device.cpp reserves SRAM from 0x20004000 to 0x20008000
                // on SAMD51x19. Stage one 8192-byte erase block before erasing it.
                self.send(b"S20004000,00002000#")?;
                self.port.flush()?;
                self.send(bytes)?;
                self.send(b"Y20004000,00000000#")?;
                self.expect(b"Y\n\r")?;
                self.flash_status()?;
                self.send(format!("W41004014,{address:08X}#").as_bytes())?;
                self.send(b"W41004004,0000A501#")?;
                self.flash_status()?;
                self.send(format!("Y{address:08X},00002000#").as_bytes())?;
                self.expect(b"Y\n\r")?;
                self.flash_status()
            }
        }
    }
    pub fn reset(&mut self) -> Result<()> {
        match self.board {
            Board::Grove => self.avr(vec![0x51], &mut []),
            Board::Wio => self.send(b"WE000ED0C,05FA0004#"),
        }
    }
}
