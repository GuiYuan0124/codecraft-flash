mod image;
mod protocol;
#[cfg(test)]
mod tests;
use crate::{diagnostics, error, host, monitor};
use anyhow::{ensure, Result};
use image::Image;
use protocol::Loader;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    thread::sleep,
    time::{Duration, Instant},
};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Board {
    Wio,
    Grove,
}
impl Board {
    fn parse(target: &str) -> Result<Self> {
        match target {
            "arduino/wio-terminal" => Ok(Self::Wio),
            "arduino/grove-beginner-kit" => Ok(Self::Grove),
            _ => Err(error::INVALID_REQUEST.failure().into()),
        }
    }
    fn block_size(self) -> usize {
        match self {
            Self::Wio => 8192,
            Self::Grove => 128,
        }
    }
    fn chip(self) -> &'static str {
        match self {
            Self::Wio => "ATSAMD51P19A",
            Self::Grove => "ATmega328P",
        }
    }
}
// Seeeduino:samd 1.8.6 boards.txt and the Wio UF2 board_config.h.
const WIO_RUNTIME: (u16, u16) = (0x2886, 0x802d);
const WIO_LOADER: (u16, u16) = (0x2886, 0x002d);

fn touch(path: &str) -> Result<()> {
    let mut port = host::open_serial(path, 1200)?;
    host::lines(&mut port, true, false)?;
    sleep(Duration::from_millis(50));
    host::lines(&mut port, false, false)?;
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
fn wait_for_wio(path: &str, serial: Option<&str>) -> Result<String> {
    let deadline = Instant::now() + Duration::from_secs(8);
    while Instant::now() < deadline {
        monitor::poll()?;
        let candidates: Vec<_> = serialport::available_ports()?
            .into_iter()
            .filter(|p| {
                let serialport::SerialPortType::UsbPort(u) = &p.port_type else {
                    return false;
                };
                (u.vid, u.pid) == WIO_LOADER
                    && (p.port_name == path
                        || (serial.is_some()
                            && u.serial_number.as_deref() == serial
                            && !(path.starts_with("/dev/cu.")
                                && p.port_name.starts_with("/dev/tty."))))
            })
            .collect();
        if candidates.len() == 1 {
            return Ok(candidates[0].port_name.clone());
        }
        sleep(Duration::from_millis(100));
    }
    Err(error::ARD_RESELECT.failure().into())
}

pub(crate) fn run(op: &str, target: &str, path: &str, file: &[u8]) -> Result<Value> {
    let started = Instant::now();
    let board = Board::parse(target)?;
    let mut image = Image::parse(board, file)?;
    let mut result = json!({
        "target":target,"chip":board.chip(),"firmwareBytes":image.size,
        "fileBytes":file.len(),"sha256":hex::encode(Sha256::digest(file)),
        "address":image.blocks[0].address,"blockBytes":board.block_size(),
        "format":if board==Board::Wio {"bin"} else {"ihex"},
        "backend":if cfg!(target_arch="wasm32") {"rust-wasm"} else {"rust-native"}
    });
    if op == "arduino-inspect" {
        result["status"] = json!("validated");
        return Ok(result);
    }
    ensure!(
        matches!(op, "arduino-flash" | "arduino-touch"),
        error::INVALID_REQUEST.failure()
    );
    monitor::begin(image.size, true, false)?;
    diagnostics::stage("connect", "Connect to the Arduino bootloader");
    monitor::stage("connect", 0)?;
    let connect = Instant::now();
    let selected = if board == Board::Wio {
        let (id, serial) = host::usb_identity(path)?;
        if id == WIO_RUNTIME {
            touch(path)?;
            if op == "arduino-touch" {
                result["status"] = json!("bootloader-requested");
                return Ok(result);
            }
            #[cfg(not(target_arch = "wasm32"))]
            {
                wait_for_wio(path, serial.as_deref().filter(|s| !s.is_empty()))?
            }
            #[cfg(target_arch = "wasm32")]
            {
                let _ = serial;
                return Err(error::ARD_RESELECT.failure().into());
            }
        } else {
            ensure!(id == WIO_LOADER, error::BRIDGE.failure());
            path.to_owned()
        }
    } else {
        path.to_owned()
    };
    ensure!(op == "arduino-flash", error::INVALID_REQUEST.failure());
    if board == Board::Wio {
        ensure!(
            host::usb_identity(&selected)?.0 == WIO_LOADER,
            error::BRIDGE.failure()
        );
    }
    // Grove Beginner：与 Hub STK500 回退对齐（波特率 + DTR/RTS 复位 + sync 重试）。
    // 旧实现：单 115200 + (false,false)→(true,true) 短延时，实机常 protocol.invalid_response，
    // 而同口走 Hub STK500 能烧通——差在复位极性和握手重试，不只是波特率。
    let grove_bauds: &[u32] = if board == Board::Grove {
        &[115_200, 57_600, 19_200]
    } else {
        &[115_200]
    };
    let mut last_err = anyhow::anyhow!("arduino identify failed");
    let mut connected = false;
    for &baud in grove_bauds {
        let mut port = match host::open_serial(&selected, baud) {
            Ok(p) => p,
            Err(e) => {
                last_err = e;
                continue;
            }
        };
        let identified = if board == Board::Grove {
            match grove_identify(&mut port) {
                Ok(()) => true,
                Err(e) => {
                    if error::cancelled(&e) {
                        return Err(e);
                    }
                    last_err = e;
                    false
                }
            }
        } else {
            let mut loader = Loader {
                board,
                port: &mut port,
            };
            match loader.identify() {
                Ok(()) => true,
                Err(e) => {
                    if error::cancelled(&e) {
                        return Err(e);
                    }
                    last_err = e;
                    false
                }
            }
        };
        if !identified {
            drop(port);
            continue;
        }
        let mut loader = Loader {
            board,
            port: &mut port,
        };
        result["connectMs"] = json!(connect.elapsed().as_millis() as u64);
        result["connectBaud"] = json!(baud);
        program(&mut loader, &mut image, &mut result)?;
        result["elapsedMs"] = json!(started.elapsed().as_millis() as u64);
        connected = true;
        break;
    }
    if !connected {
        return Err(last_err);
    }
    Ok(result)
}

/// Hub STK500 `toggleReset`：DTR=false/RTS=true → DTR=true/RTS=false，并留够 Optiboot 窗口。
fn grove_toggle_reset(port: &mut host::Port) -> Result<()> {
    host::lines(port, false, true)?;
    sleep(Duration::from_millis(60));
    host::lines(port, true, false)?;
    sleep(Duration::from_millis(260));
    Ok(())
}

/// 复位后串口常有脏字节；不丢弃会让 STK_GET_SYNC 对到垃圾 → protocol.invalid_response。
fn grove_discard_input(port: &mut host::Port) {
    let deadline = Instant::now() + Duration::from_millis(40);
    let mut buf = [0u8; 64];
    while Instant::now() < deadline {
        match std::io::Read::read(port, &mut buf) {
            Ok(0) => break,
            Ok(_) => {}
            Err(_) => break,
        }
    }
}

/// 单档波特率下：周期性复位 + GET_SYNC 重试（对齐 Hub syncBootloader 窗口）。
fn grove_identify(port: &mut host::Port) -> Result<()> {
    let sync_deadline = Instant::now() + Duration::from_secs(3);
    // 强制第一次循环就复位（与 STK500 lastResetAt=0 行为一致）
    let mut last_reset = Instant::now()
        .checked_sub(Duration::from_secs(2))
        .unwrap_or_else(Instant::now);
    let mut last_err = anyhow::anyhow!("arduino identify failed");
    while Instant::now() < sync_deadline {
        monitor::poll()?;
        if last_reset.elapsed() > Duration::from_millis(1200) {
            if let Err(e) = grove_toggle_reset(port) {
                last_err = e;
                sleep(Duration::from_millis(90));
                continue;
            }
            last_reset = Instant::now();
            grove_discard_input(port);
        }
        let mut loader = Loader {
            board: Board::Grove,
            port,
        };
        match loader.identify() {
            Ok(()) => return Ok(()),
            Err(e) => {
                if error::cancelled(&e) {
                    return Err(e);
                }
                last_err = e;
                sleep(Duration::from_millis(90));
            }
        }
    }
    Err(last_err)
}

fn program<P: Read + Write>(
    loader: &mut Loader<P>,
    image: &mut Image,
    result: &mut Value,
) -> Result<()> {
    diagnostics::stage("write", "Write application flash");
    monitor::stage("write", 0)?;
    let start = Instant::now();
    let mut confirmed = 0;
    for block in &mut image.blocks {
        if block.count != block.bytes.len() {
            let mut previous = vec![0; block.bytes.len()];
            loader
                .read_block(block.address, &mut previous)
                .map_err(|e| error::at(e, block.address))?;
            for (i, present) in block.present.iter().enumerate() {
                if !present {
                    block.bytes[i] = previous[i];
                }
            }
        }
        loader
            .write_block(block.address, &block.bytes)
            .map_err(|e| error::at(e, block.address))?;
        confirmed += block.count;
        monitor::stage("write", confirmed)?;
    }
    result["writeMs"] = json!(start.elapsed().as_millis() as u64);
    let verify = Instant::now();
    diagnostics::stage("verify", "Read back and compare all written blocks");
    monitor::stage("verify", 0)?;
    confirmed = 0;
    for block in &image.blocks {
        let mut got = vec![0; block.bytes.len()];
        loader
            .read_block(block.address, &mut got)
            .map_err(|e| error::at(e, block.address))?;
        if let Some(i) = got.iter().zip(&block.bytes).position(|(a, b)| a != b) {
            return Err(error::BYTE_MISMATCH.failure().at(block.address + i).into());
        }
        confirmed += block.count;
        monitor::stage("verify", confirmed)?;
    }
    result["verifyMs"] = json!(verify.elapsed().as_millis() as u64);
    diagnostics::stage("reset", "Restart the verified application");
    monitor::stage("reset", 0)?;
    loader.reset()?;
    monitor::stage("done", confirmed)?;
    result["programmedBytes"] = json!(image.blocks.len() * loader.board.block_size());
    result["verifiedBytes"] = result["programmedBytes"].clone();
    result["status"] = json!("verified");
    Ok(())
}
