//! ESP32-S3 qualification and RAM loading. Register definitions match the pinned Go adapter and Espressif ESP32S3ROM.
use crate::{
    plan::Profile,
    wire::{words, xor, Session},
};
use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use std::{
    thread::sleep,
    time::{Duration, Instant},
};
#[derive(Deserialize)]
struct Stub {
    entry: u32,
    text_start: u32,
    data_start: u32,
    text: String,
    data: String,
}
pub(crate) struct Chip {
    pub wire: Session,
    pub identity: (u32, u32),
    pub capacity: usize,
    pub block: usize,
    pub connection_retries: usize,
}
impl Session {
    fn reg(&mut self, addr: u32) -> Result<u32> {
        Ok(self
            .cmd(0x0a, &words(&[addr]), 0, Duration::from_secs(2))?
            .0)
    }
    fn set_reg(&mut self, addr: u32, value: u32, mask: u32) -> Result<()> {
        self.ack(9, &words(&[addr, value, mask, 0]), 0)
    }
    fn upload(&mut self, block: usize) -> Result<()> {
        let stub: Stub = serde_json::from_str(include_str!("../../go/assets/esp32s3.json"))?;
        for (start, b64) in [(stub.text_start, stub.text), (stub.data_start, stub.data)] {
            let bytes = STANDARD.decode(b64)?;
            self.ack(
                5,
                &words(&[
                    bytes.len() as u32,
                    bytes.len().div_ceil(block) as u32,
                    block as u32,
                    start,
                ]),
                0,
            )?;
            for (i, data) in bytes.chunks(block).enumerate() {
                self.data_command(7, i, data)?;
            }
        }
        self.ack(6, &words(&[0, stub.entry]), 0)?;
        ensure!(
            self.packet(Instant::now() + Duration::from_secs(3))? == b"OHAI",
            "missing RAM stub greeting"
        );
        self.stub = true;
        Ok(())
    }
    pub(crate) fn data_command(&mut self, op: u8, seq: usize, data: &[u8]) -> Result<()> {
        let mut b = words(&[data.len() as u32, seq as u32, 0, 0]);
        b.extend_from_slice(data);
        self.ack(op, &b, xor(data))
    }
    fn capacity(&mut self) -> Result<usize> {
        const SPI: u32 = 0x60002000;
        let (usr, usr2) = (SPI + 0x18, SPI + 0x20);
        let (old, old2) = (self.reg(usr)?, self.reg(usr2)?);
        let read = (|| {
            for (a, v) in [
                (SPI + 0x28, 23),
                (usr, 1 << 31 | 1 << 28),
                (usr2, 7 << 28 | 0x9f),
                (SPI + 0x58, 0),
                (SPI, 1 << 18),
            ] {
                self.set_reg(a, v, u32::MAX)?;
            }
            for _ in 0..10 {
                if self.reg(SPI)? & (1 << 18) == 0 {
                    let mut code = self.reg(SPI + 0x58)? >> 16 & 255;
                    if (0x34..=0x3a).contains(&code) {
                        code -= 0x20
                    }
                    if (0x20..=0x22).contains(&code) {
                        code -= 6
                    }
                    ensure!((0x14..=0x1c).contains(&code), "unknown JEDEC capacity");
                    return Ok(1usize << code);
                }
            }
            bail!("SPI RDID timed out")
        })();
        let restore = self.set_reg(usr, old, u32::MAX);
        let restore2 = self.set_reg(usr2, old2, u32::MAX);
        restore?;
        restore2?;
        read
    }
    pub(crate) fn reset(&mut self) -> Result<()> {
        self.set_reg(0x6000812c, 0, 1)?;
        self.signals(false, true, 100)?;
        self.signals(false, false, 0)
    }
}
impl Chip {
    pub(crate) fn connect(
        path: &str,
        p: &Profile,
        baud: u32,
        block: usize,
        expected: Option<(u32, u32)>,
    ) -> Result<Self> {
        let mut pinned = expected;
        let mut retries = 0;
        let (mut s, identity, flash_block) = loop {
            let mut s = Session::open(path, p)?;
            s.sync()?;
            let security = s.cmd(0x14, &[], 0, Duration::from_secs(2))?.1;
            ensure!(
                u32::from_le_bytes(security[12..16].try_into()?) == 9
                    && u32::from_le_bytes(security[..4].try_into()?) & 5 == 0
                    && security[4] == 0,
                "unexpected or protected ESP32-S3"
            );
            let identity = (s.reg(0x60007044)?, s.reg(0x60007048)? & 0xffff);
            ensure!(
                pinned.is_none_or(|id| id == identity),
                "device identity changed during retry"
            );
            pinned = Some(identity);
            let usb_otg = s.usb == (0x303a, 9);
            let flash_block = if usb_otg { block.min(2048) } else { block };
            let ram_block = if s.watcher {
                if retries == 0 {
                    64
                } else {
                    32
                }
            } else if usb_otg {
                2048
            } else {
                0x1800
            };
            match s.upload(ram_block) {
                Ok(()) => break (s, identity, flash_block),
                Err(e) if s.watcher && retries < 2 && e.is::<crate::wire::RamChecksum>() => {
                    retries += 1;
                    crate::diagnostics::retry(
                        "connect",
                        "connect.stub_retry",
                        None,
                        format_args!("Retry RAM stub upload: {e:#}"),
                    );
                    crate::monitor::retry()?;
                    drop(s);
                    sleep(Duration::from_millis(200));
                }
                Err(e) => return Err(e.context("upload RAM stub")),
            }
        };
        if baud != s.baud {
            s.ack(0x0f, &words(&[baud, s.baud]), 0)?;
            s.port.set_baud_rate(baud)?;
            s.baud = baud;
            sleep(Duration::from_millis(50));
        }
        let capacity = s.capacity().context("JEDEC capacity")?;
        ensure!(
            capacity >= p.layout_bytes && p.physical_bytes.is_none_or(|n| capacity == n),
            "flash capacity mismatch"
        );
        s.ack(
            0x0b,
            &words(&[0, capacity as u32, 65536, 4096, 256, 65535]),
            0,
        )?;
        Ok(Self {
            wire: s,
            identity,
            capacity,
            block: flash_block,
            connection_retries: retries,
        })
    }
}
