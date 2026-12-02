//! Range reads with per-stream and device-side digest verification.
use crate::error;
use crate::{chip::Chip, plan::profile, wire::words};
use anyhow::{ensure, Context, Result};
use md5::{Digest, Md5};
use serde::Serialize;
use std::{
    io::Write,
    path::Path,
    time::{Duration, Instant},
};

pub(crate) fn receive(
    chip: &mut Chip,
    address: usize,
    size: usize,
    block: usize,
) -> Result<Vec<u8>> {
    let s = &mut chip.wire;
    s.ack(
        0xd2,
        &words(&[address as u32, size as u32, block as u32, 1]),
        0,
    )?;
    let mut data = Vec::with_capacity(size);
    while data.len() < size {
        let packet = s.packet(Instant::now() + Duration::from_secs(5))?;
        if packet.len() != block.min(size - data.len()) {
            let mut failure = error::PROTOCOL.failure();
            failure.message = "incorrect read packet length".into();
            return Err(failure.at(address + data.len()).into());
        }
        data.extend_from_slice(&packet);
        s.raw_ack(data.len())?;
    }
    ensure!(
        s.packet(Instant::now() + Duration::from_secs(5))?
            .as_slice()
            == &Md5::digest(&data)[..],
        error::STREAM_DIGEST.failure()
    );
    Ok(data)
}
/// Export receipt. The output becomes visible only after all checks and reset complete.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    address: usize,
    length: usize,
    md5: String,
    read_retries: usize,
    programmed_bytes: usize,
}
/// Read an explicit layout-bounded flash interval into a new file. Existing outputs are preserved.
pub fn export(
    port: &str,
    target: &str,
    addr: usize,
    len: usize,
    baud: Option<u32>,
    path: &Path,
) -> Result<Receipt> {
    let p = profile(target)?;
    let rate = baud.unwrap_or(p.default_baud);
    ensure!(
        len > 0
            && addr
                .checked_add(len)
                .is_some_and(|end| end <= p.layout_bytes)
            && p.bauds.contains(&rate),
        "invalid read range or baud"
    );
    ensure!(!path.exists(), "output already exists");
    let directory = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let mut tmp = tempfile::NamedTempFile::new_in(directory)?;
    let mut chip = Chip::connect(port, &p, rate, 4096, None)?;
    if addr + len > chip.capacity {
        return Err(error::CAPACITY
            .failure()
            .at(addr)
            .and_reset(chip.wire.reset())
            .into());
    }
    let identity = chip.identity;
    let mut block = if chip.wire.watcher {
        512
    } else {
        chip.block.min(4096)
    };
    let mut retries = 0;
    let mut digest = Md5::new();
    for pos in (0..len).step_by(65536) {
        let size = 65536.min(len - pos);
        for attempt in 0..=2 {
            match receive(&mut chip, addr + pos, size, block) {
                Ok(bytes) => {
                    digest.update(&bytes);
                    tmp.write_all(&bytes)?;
                    break;
                }
                Err(e) if attempt == 2 => {
                    let _ = chip.wire.signals(false, true, 100);
                    let _ = chip.wire.signals(false, false, 0);
                    return Err(e.context("flash export failed"));
                }
                Err(_) => {
                    retries += 1;
                    block = (block / 2).max(128);
                    drop(chip);
                    std::thread::sleep(Duration::from_millis(200));
                    chip = Chip::connect(port, &p, rate, 4096, Some(identity))?;
                }
            }
        }
    }
    let device = chip
        .wire
        .cmd(
            0x13,
            &words(&[addr as u32, len as u32, 0, 0]),
            0,
            Duration::from_secs(5 + (len as u64 * 12).div_ceil(1048576)),
        )?
        .1;
    let expected = digest.finalize();
    if device[..] != expected[..] {
        return Err(error::MD5
            .failure()
            .at(addr)
            .and_reset(chip.wire.reset())
            .into());
    }
    chip.wire.reset()?;
    tmp.as_file().sync_all()?;
    tmp.persist_noclobber(path)
        .context("publish verified read output")?;
    Ok(Receipt {
        address: addr,
        length: len,
        md5: hex::encode(device),
        read_retries: retries,
        programmed_bytes: 0,
    })
}
