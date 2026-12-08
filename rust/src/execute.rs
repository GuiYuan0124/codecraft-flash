//! Identity-bound full programming, independent device digest and optional complete byte comparison.
use crate::error;
use crate::{
    chip::Chip,
    image::{self, Chunk},
    plan::{profile, Plan},
    wire::words,
};
use anyhow::{Context, Result};
use md5::{Digest, Md5};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    path::Path,
    thread::sleep,
    time::{Duration, Instant},
};

/// Factory programming or read-only verification.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Operation {
    Flash,
    Verify,
}
/// Completed timings in milliseconds. Elapsed includes host preparation.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    status: &'static str,
    operation: &'static str,
    sha256: String,
    baud: u32,
    capacity_bytes: usize,
    effective_block_bytes: usize,
    covered_bytes: usize,
    erased_only_bytes: usize,
    skipped_bytes: usize,
    preserved_bytes: usize,
    skipped_ranges: Vec<RegionDigest>,
    compare_ms: f64,
    programmed_bytes: usize,
    compressed_bytes: usize,
    readback_bytes: usize,
    write_retries: usize,
    connection_retries: usize,
    frame_retries: usize,
    range_replays: usize,
    readback_retries: usize,
    readback_bauds: Vec<u32>,
    readback_block_bytes: Vec<usize>,
    digests: Vec<RegionDigest>,
    prepare_ms: f64,
    connect_ms: f64,
    write_ms: f64,
    verify_ms: f64,
    readback_ms: f64,
    reset_ms: f64,
    elapsed_ms: f64,
}
#[derive(Serialize)]
struct RegionDigest {
    offset: usize,
    length: usize,
    md5: String,
}
fn device_md5(chip: &mut Chip, offset: usize, length: usize) -> Result<Vec<u8>> {
    let timeout = Duration::from_secs(5 + (length as u64 * 12).div_ceil(1048576));
    Ok(chip
        .wire
        .cmd(
            0x13,
            &words(&[offset as u32, length as u32, 0, 0]),
            0,
            timeout,
        )
        .map_err(|err| error::at(err, offset))?
        .1)
}

fn milliseconds(at: Instant) -> f64 {
    at.elapsed().as_secs_f64() * 1000.
}
pub(crate) fn write_chunk(
    chip: &mut Chip,
    c: &Chunk,
    budget: &mut usize,
    frame_retries: &mut usize,
) -> Result<()> {
    let block = chip.block;
    let s = &mut chip.wire;
    s.ack(
        0x10,
        &words(&[
            c.len.next_multiple_of(4) as u32,
            c.compressed.len().div_ceil(block) as u32,
            block as u32,
            c.flash_offset as u32,
        ]),
        0,
    )?;
    for (i, data) in c.compressed.chunks(block).enumerate() {
        loop {
            match s.data_command(0x11, i, data) {
                Ok(()) => break,
                Err(e) if *budget > 0 && e.is::<crate::wire::RejectedChecksum>() => {
                    // Espressif esp-flasher-stub v2.0.0, src/command_handler.c s_flash_defl_data:
                    // C1/00 returns before s_pending_post_process is set. The stream has not advanced.
                    *budget -= 1;
                    *frame_retries += 1;
                    crate::diagnostics::retry(
                        "write",
                        "write.frame_retry",
                        Some(c.flash_offset),
                        format_args!("Retry compressed frame {i}: {e:#}"),
                    );
                    crate::monitor::retry()?;
                    s.conservative = true;
                }
                Err(e) => return Err(e),
            }
        }
        crate::monitor::write_frame(i * block + data.len(), c.compressed.len(), c.len)?;
    }
    s.ack(0x12, &words(&[1]), 0)
}
fn read_chunk(c: &mut Chip, offset: usize, bytes: &[u8], block: usize) -> Result<()> {
    let got = crate::read::receive(c, offset, bytes.len(), block)?;
    if let Some(i) = got.iter().zip(bytes).position(|(a, b)| a != b) {
        anyhow::bail!(error::BYTE_MISMATCH.failure().at(offset + i));
    }
    Ok(())
}
/// Identify the selected chip, check its JEDEC size and return it to the application.
pub fn probe(port: &str, target: &str) -> Result<usize> {
    Ok(probe_details(port, target)?.0)
}
/// Qualified flash capacity, USB bridge and RAM upload retry count.
pub fn probe_details(port: &str, target: &str) -> Result<(usize, (u16, u16), usize)> {
    let mut chip = Chip::connect(port, &profile(target)?, 115200, 4096, None)?;
    let n = chip.capacity;
    crate::diagnostics::stage("reset", "Reset the device");
    chip.wire.reset().with_context(|| error::RESET.failure())?;
    Ok((n, chip.wire.usb, chip.connection_retries))
}
/// Execute a validated deployment. Validate the input file before touching the serial port.
/// A lost acknowledgement replays the same interval after checking chip identity again.
pub fn run(
    plan: &Plan,
    path: &Path,
    port: &str,
    mode: Operation,
    readback: bool,
    jobs: usize,
    erase_padding: bool,
) -> Result<Outcome> {
    let start = Instant::now();
    crate::diagnostics::stage("prepare", "Validate and prepare the firmware image");
    crate::monitor::begin(plan.write_bytes(), mode == Operation::Flash, readback)?;
    let data = image::load(path, plan)?;
    execute_bytes(
        plan,
        &data,
        port,
        mode,
        readback,
        jobs,
        erase_padding,
        start,
    )
}
/// Validate caller-supplied bytes before opening the transport.
pub fn run_bytes(
    plan: &Plan,
    data: &[u8],
    port: &str,
    mode: Operation,
    readback: bool,
    jobs: usize,
) -> Result<Outcome> {
    let start = Instant::now();
    crate::diagnostics::stage("prepare", "Validate and prepare the firmware image");
    crate::monitor::begin(plan.write_bytes(), mode == Operation::Flash, readback)?;
    image::validate(data, plan)?;
    execute_bytes(plan, data, port, mode, readback, jobs, false, start)
}
#[allow(clippy::too_many_arguments)]
fn execute_bytes(
    plan: &Plan,
    data: &[u8],
    port: &str,
    mode: Operation,
    readback: bool,
    jobs: usize,
    erase_padding: bool,
    start: Instant,
) -> Result<Outcome> {
    let p = profile(&plan.target)?;
    let quick = plan.write_policy == "quick-upgrade";
    let table = if quick {
        Some(image::upgrade_table(data, plan).with_context(|| error::UPGRADE_RANGES.failure())?)
    } else {
        None
    };
    let mut chunks = if mode == Operation::Flash && !quick {
        image::prepare(data, plan, jobs)?
    } else {
        Vec::new()
    };
    let mut prepare_ms = milliseconds(start);
    let at = Instant::now();
    crate::diagnostics::stage(
        "connect",
        "Identify the chip and qualify the Flash capacity",
    );
    crate::monitor::stage("connect", 0)?;
    let mut chip = Chip::connect(port, &p, plan.baud, plan.block_bytes, None)?;
    // 非 0 地址小包跳过厂测布局校验；仅 address=0 的合并 BIN 才比对芯片 revision/布局。
    if plan.address == 0
        && p.id.starts_with("esp/")
        && !image::factory(data, chip.capacity, &p, chip.revision)
    {
        return Err(error::INCOMPATIBLE
            .failure()
            .and_reset(chip.wire.reset())
            .into());
    }
    // 越界保护：写入终点不得超过芯片容量。
    if plan
        .address
        .checked_add(plan.size_bytes)
        .is_none_or(|end| end > chip.capacity)
    {
        return Err(error::INCOMPATIBLE
            .failure()
            .and_reset(chip.wire.reset())
            .into());
    }
    let (identity, capacity, block) = (chip.identity, chip.capacity, chip.block);
    crate::diagnostics::info(
        "connect",
        "device.identified",
        None,
        format_args!(
            "{}, {capacity} flash bytes, {} baud, {block}-byte write blocks",
            p.chip, plan.baud
        ),
    );
    let mut connection_retries = chip.connection_retries;
    let connect_ms = milliseconds(at);
    let mut skipped = BTreeMap::new();
    let mut compare_ms = 0.;
    if let Some(table) = table {
        let at = Instant::now();
        crate::monitor::stage("compare", 0)?;
        crate::diagnostics::stage(
            "compare",
            "Check installed partition table and compare upgrade partitions",
        );
        let preflight = (|| -> Result<()> {
            if device_md5(&mut chip, table, 4096)?[..]
                != Md5::digest(&data[table..table + 4096])[..]
            {
                anyhow::bail!(error::UPGRADE_TABLE.failure().at(table));
            }
            if mode == Operation::Flash {
                for r in &plan.ranges {
                    let actual = device_md5(&mut chip, r.offset, r.length)?;
                    if actual[..] == Md5::digest(&data[r.offset..r.offset + r.length])[..] {
                        crate::diagnostics::info(
                            "compare",
                            "upgrade.skipped",
                            Some(r.offset),
                            format_args!("Matched {} bytes; skip write", r.length),
                        );
                        skipped.insert(r.offset, actual);
                    }
                }
            }
            Ok(())
        })();
        if let Err(error) = preflight {
            let failure = error::FlashError::classify(&error).and_reset(chip.wire.reset());
            return Err(error.context(failure));
        }
        compare_ms = milliseconds(at);
        if mode == Operation::Flash {
            let at = Instant::now();
            let mut changed = plan.clone();
            changed.ranges.retain(|r| !skipped.contains_key(&r.offset));
            chunks = image::prepare(data, &changed, jobs)?;
            crate::monitor::write_total(changed.ranges.iter().map(|r| r.length).sum())?;
            prepare_ms += milliseconds(at);
        }
    }
    let at = Instant::now();
    let mut erased_only = 0;
    let (mut programmed, mut compressed, mut range_replays, mut frame_retries) = (0, 0, 0, 0);
    let mut conservative_session = false;
    if mode == Operation::Flash {
        crate::diagnostics::stage("write", "Program the selected Flash ranges");
        crate::monitor::stage("write", 0)?;
    }
    for chunk in chunks {
        let erase_only = erase_padding
            && erase_eligible(
                chunk.flash_offset,
                &data[chunk.offset..chunk.offset + chunk.len],
            );
        let mut budget = plan.max_retries;
        chip.wire.conservative = conservative_session;
        loop {
            let result = if erase_only {
                // Espressif RAM stub ERASE_REGION takes offset and size. Only whole sectors in the image qualify.
                chip.wire
                    .cmd(
                        0xd1,
                        &words(&[chunk.flash_offset as u32, chunk.len as u32]),
                        0,
                        Duration::from_secs(30),
                    )
                    .map(|_| ())
            } else {
                write_chunk(&mut chip, &chunk, &mut budget, &mut frame_retries)
            };
            match result {
                Ok(()) => break,
                Err(e) if budget == 0 || error::cancelled(&e) => {
                    return Err(error::at(e, chunk.flash_offset))
                }
                Err(e) => {
                    crate::diagnostics::retry(
                        "write",
                        "write.range_retry",
                        Some(chunk.flash_offset),
                        format_args!("Replay write interval: {e:#}"),
                    );
                    range_replays += 1;
                    crate::monitor::retry()?;
                    budget -= 1;
                    conservative_session = true;
                    drop(chip);
                    sleep(Duration::from_millis(200));
                    chip = Chip::connect(port, &p, plan.baud, plan.block_bytes, Some(identity))
                        .map_err(|err| error::at(err, chunk.flash_offset))?;
                    connection_retries += chip.connection_retries;
                    chip.wire.conservative = true;
                }
            }
        }
        if erase_only {
            erased_only += chunk.len;
        } else {
            programmed += chunk.len;
            compressed += chunk.compressed.len();
        }
        crate::monitor::stage("write", programmed + erased_only)?;
    }
    let write_ms = milliseconds(at);
    let at = Instant::now();
    crate::diagnostics::stage("verify", "Compare device MD5 for the selected ranges");
    crate::monitor::stage("verify", 0)?;
    let mut verified = 0;
    let mut digests = Vec::new();
    for r in &plan.ranges {
        let flash_at = plan.address + r.offset;
        let expected = Md5::digest(&data[r.offset..r.offset + r.length]);
        let actual = match skipped.get(&r.offset) {
            Some(matched) => matched.clone(),
            None => device_md5(&mut chip, flash_at, r.length)?,
        };
        if actual[..] != expected[..] {
            let mut failure = error::MD5.failure().at(flash_at);
            if mode == Operation::Verify {
                failure = failure.and_reset(chip.wire.reset());
            }
            return Err(failure.into());
        }
        let md5 = hex::encode(actual);
        crate::diagnostics::info(
            "verify",
            "verify.md5_matched",
            Some(flash_at),
            format_args!("Device MD5 matched {md5} for {} bytes", r.length),
        );
        digests.push(RegionDigest {
            offset: flash_at,
            length: r.length,
            md5,
        });
        verified += r.length;
        crate::monitor::stage("verify", verified)?;
    }
    let verify_ms = milliseconds(at);
    let at = Instant::now();
    let (mut read_bytes, mut read_retries) = (0, 0);
    let mut baud = plan.baud;
    let default_packet = if chip.wire.watcher { 512 } else { 4096 };
    let mut packet = block.min(plan.native_read_block.unwrap_or(default_packet));
    let (mut bauds, mut packets) = (Vec::new(), Vec::new());
    if readback {
        crate::diagnostics::stage("readback", "Read back and compare the selected bytes");
        crate::monitor::stage("readback", 0)?;
        bauds.push(baud);
        packets.push(packet);
        for r in &plan.ranges {
            for file_offset in (r.offset..r.offset + r.length).step_by(plan.range_bytes) {
                let bytes =
                    &data[file_offset..(file_offset + plan.range_bytes).min(r.offset + r.length)];
                let flash_at = plan.address + file_offset;
                for attempt in 0..=plan.max_retries {
                    match read_chunk(&mut chip, flash_at, bytes, packet) {
                        Ok(()) => break,
                        Err(e) if attempt == plan.max_retries || error::cancelled(&e) => {
                            return Err(error::at(e, flash_at))
                        }
                        Err(e) => {
                            read_retries += 1;
                            crate::monitor::retry()?;
                            crate::diagnostics::retry(
                                "readback",
                                "readback.retry",
                                Some(flash_at),
                                format_args!("Retry readback interval: {e:#}"),
                            );
                            if chip.wire.watcher {
                                if packet > 128 {
                                    packet /= 2;
                                    packets.push(packet);
                                } else if baud > 115200 {
                                    baud = if baud > 2000000 { 2000000 } else { 115200 };
                                    bauds.push(baud);
                                }
                            }
                            drop(chip);
                            sleep(Duration::from_millis(200));
                            chip = Chip::connect(port, &p, baud, plan.block_bytes, Some(identity))
                                .map_err(|err| error::at(err, flash_at))?;
                            connection_retries += chip.connection_retries;
                        }
                    }
                }
                read_bytes += bytes.len();
                crate::monitor::stage("readback", read_bytes)?;
            }
        }
    }
    let readback_ms = if readback { milliseconds(at) } else { 0. };
    let at = Instant::now();
    crate::diagnostics::stage("reset", "Reset the device");
    crate::monitor::stage("reset", 0)?;
    chip.wire.reset().with_context(|| error::RESET.failure())?;
    crate::monitor::stage("done", 0)?;
    Ok(Outcome {
        status: "verified",
        operation: if mode == Operation::Flash {
            "flash"
        } else {
            "verify"
        },
        sha256: plan.sha256.clone(),
        baud: plan.baud,
        capacity_bytes: capacity,
        effective_block_bytes: block,
        covered_bytes: programmed + erased_only,
        erased_only_bytes: erased_only,
        skipped_bytes: plan
            .ranges
            .iter()
            .filter(|r| skipped.contains_key(&r.offset))
            .map(|r| r.length)
            .sum(),
        preserved_bytes: if quick {
            plan.size_bytes - plan.write_bytes()
        } else {
            0
        },
        skipped_ranges: plan
            .ranges
            .iter()
            .filter_map(|r| {
                skipped.get(&r.offset).map(|digest| RegionDigest {
                    offset: plan.address + r.offset,
                    length: r.length,
                    md5: hex::encode(digest),
                })
            })
            .collect(),
        compare_ms,
        programmed_bytes: programmed,
        compressed_bytes: compressed,
        readback_bytes: read_bytes,
        write_retries: frame_retries + range_replays,
        connection_retries,
        frame_retries,
        range_replays,
        readback_retries: read_retries,
        readback_bauds: bauds,
        readback_block_bytes: packets,
        digests,
        prepare_ms,
        connect_ms,
        write_ms,
        verify_ms,
        readback_ms,
        reset_ms: milliseconds(at),
        elapsed_ms: milliseconds(start),
    })
}

fn erase_eligible(offset: usize, data: &[u8]) -> bool {
    offset.is_multiple_of(4096)
        && !data.is_empty()
        && data.len().is_multiple_of(4096)
        && data.iter().all(|b| *b == 255)
}
#[cfg(test)]
mod erased_sectors {
    use super::*;
    #[test]
    fn require_complete_aligned_erased_bytes() {
        let mut b = vec![255; 4096];
        assert!(erase_eligible(4096, &b));
        assert!(!erase_eligible(1, &b));
        assert!(!erase_eligible(0, &b[..4095]));
        b[4095] = 254;
        assert!(!erase_eligible(0, &b));
    }
}
