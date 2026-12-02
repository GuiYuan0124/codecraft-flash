#![forbid(unsafe_code)]
//! Native command line entry point.
use anyhow::Result;
use clap::{Args, Parser, Subcommand};
use mcu_esptool::{
    execute::{self, Operation},
    image, plan,
};
use serde_json::json;
use std::{path::PathBuf, time::Instant};
#[derive(Parser)]
#[command(version, about = "Native ESP factory image programmer")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}
#[derive(Subcommand)]
enum Command {
    /// Print validated write and erase intervals without accessing hardware.
    Plan { manifest: PathBuf },
    /// Validate and compress the complete deployment offline.
    Prepare {
        manifest: PathBuf,
        image: PathBuf,
        #[arg(long, default_value_t = 4)]
        jobs: usize,
    },
    /// Check the selected ESP chip and flash capacity, then reset it.
    Probe {
        #[arg(long)]
        target: String,
        #[arg(long)]
        port: String,
    },
    /// Export a verified flash range into a new file.
    ReadFlash {
        #[arg(long)]
        target: String,
        #[arg(long)]
        port: String,
        #[arg(long,value_parser=number)]
        address: usize,
        #[arg(long,value_parser=number)]
        length: usize,
        #[arg(long)]
        baud: Option<u32>,
        output: PathBuf,
    },
    /// Program all selected bytes, validate device MD5 and reset.
    Flash {
        #[command(flatten)]
        device: Device,
        /// Override the native write packet size (1024 to 16384 in powers of two).
        #[arg(long)]
        write_block_bytes: Option<usize>,
    },
    /// Check an installed firmware without programming.
    Verify(Device),
}
#[derive(Args)]
struct Device {
    /// Erase whole aligned all-0xFF intervals instead of sending them as deflate writes.
    #[arg(long)]
    erase_padding: bool,
    #[arg(long)]
    port: String,
    #[arg(long)]
    readback: bool,
    /// Initial packet size for verified byte readback. Watcher reduces it on receive errors.
    #[arg(long, requires = "readback")]
    read_block_bytes: Option<usize>,
    #[arg(long, default_value_t = 4)]
    jobs: usize,
    manifest: PathBuf,
    image: PathBuf,
}
fn number(s: &str) -> Result<usize, std::num::ParseIntError> {
    if let Some(h) = s.strip_prefix("0x") {
        usize::from_str_radix(h, 16)
    } else {
        s.parse()
    }
}
fn main() -> Result<()> {
    let value = match Cli::parse().command {
        Command::ReadFlash {
            target,
            port,
            address,
            length,
            baud,
            output,
        } => serde_json::to_value(mcu_esptool::read::export(
            &port, &target, address, length, baud, &output,
        )?)?,
        Command::Plan { manifest } => {
            serde_json::to_value(plan::parse(&std::fs::read(manifest)?)?)?
        }
        Command::Prepare {
            manifest,
            image: path,
            jobs,
        } => {
            let at = Instant::now();
            let p = plan::parse(&std::fs::read(manifest)?)?;
            let bytes = image::load(&path, &p)?;
            let chunks = image::prepare(&bytes, &p, jobs)?;
            json!({"writeBytes":p.write_bytes(),"compressedBytes":chunks.iter().map(|c|c.compressed_bytes()).sum::<usize>(),"chunks":chunks.len(),"jobs":jobs,"elapsedMs":at.elapsed().as_secs_f64()*1000.})
        }
        Command::Probe { target, port } => {
            json!({"status":"identified","chip":mcu_esptool::plan::chip_name(&target)?,"capacityBytes":execute::probe(&port,&target)?})
        }
        cmd => {
            let (d, op, write_block_bytes) = match cmd {
                Command::Flash {
                    device,
                    write_block_bytes,
                } => (device, Operation::Flash, write_block_bytes),
                Command::Verify(d) => (d, Operation::Verify, None),
                _ => unreachable!(),
            };
            let mut p = plan::parse(&std::fs::read(d.manifest)?)?;
            if let Some(bytes) = write_block_bytes {
                p = p.with_native_write_block(bytes)?;
            }
            if let Some(bytes) = d.read_block_bytes {
                p = p.with_native_read_block(bytes)?;
            }
            serde_json::to_value(execute::run(
                &p,
                &d.image,
                &d.port,
                op,
                d.readback,
                d.jobs,
                d.erase_padding,
            )?)?
        }
    };
    println!("{}", serde_json::to_string_pretty(&value)?);
    Ok(())
}
