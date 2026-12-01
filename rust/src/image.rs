//! Factory validation and deterministic parallel preparation of independent deflate streams.
use crate::plan::{profile, Plan};
#[cfg(not(target_arch = "wasm32"))]
use anyhow::Context;
use anyhow::{ensure, Result};
use flate2::{write::ZlibEncoder, Compression};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::Path;

/// Read at most the declared size plus one byte, then validate before opening any UART.
pub fn load(path: &Path, plan: &Plan) -> Result<Vec<u8>> {
    let mut image = Vec::with_capacity(plan.size_bytes);
    std::fs::File::open(path)?
        .take(plan.size_bytes as u64 + 1)
        .read_to_end(&mut image)?;
    validate(&image, plan)?;
    Ok(image)
}
fn header(data: &[u8], offset: usize) -> bool {
    data.get(offset..)
        .is_some_and(|b| b.len() >= 24 && b[0] == 0xe9 && b[12..14] == [9, 0])
}
fn factory(data: &[u8], cap: usize) -> bool {
    if !header(data, 0) {
        return false;
    }
    for table in (4096..data.len()).step_by(4096) {
        for p in data[table..data.len().min(table + 0xc00)].chunks_exact(32) {
            if p[..2] != [0xaa, 0x50] {
                break;
            }
            if p[2] != 0 {
                continue;
            }
            let start = u32::from_le_bytes(p[4..8].try_into().unwrap()) as usize;
            let size = u32::from_le_bytes(p[8..12].try_into().unwrap()) as usize;
            if start >= table + 4096
                && size >= 24
                && start.checked_add(size).is_some_and(|end| end <= cap)
                && header(data, start)
            {
                return true;
            }
        }
    }
    false
}
pub(crate) fn validate(image: &[u8], p: &Plan) -> Result<()> {
    ensure!(
        image.len() == p.size_bytes
            && hex::encode(Sha256::digest(image)) == p.sha256
            && factory(image, profile(&p.target)?.layout_bytes),
        "BIN size, SHA-256 or factory layout mismatch"
    );
    Ok(())
}
/// One independently replayable compressed NOR write.
pub struct Chunk {
    pub(crate) offset: usize,
    pub(crate) len: usize,
    pub(crate) compressed: Vec<u8>,
}
impl Chunk {
    /// Bytes sent inside FLASH_DEFL_DATA payloads, before SLIP framing.
    pub fn compressed_bytes(&self) -> usize {
        self.compressed.len()
    }
}
fn compress(offset: usize, bytes: &[u8]) -> Result<Chunk> {
    let mut encoder = ZlibEncoder::new(Vec::with_capacity(bytes.len() / 2), Compression::best());
    encoder.write_all(bytes)?;
    encoder.write_all(&[255; 3][..bytes.len().next_multiple_of(4) - bytes.len()])?;
    Ok(Chunk {
        offset,
        len: bytes.len(),
        compressed: encoder.finish()?,
    })
}
/// Compress ordered intervals with bounded workers. A single worker provides the serial baseline.
/// Input must come from [load] or have the same validated identity.
pub fn prepare(image: &[u8], p: &Plan, jobs: usize) -> Result<Vec<Chunk>> {
    ensure!(
        image.len() == p.size_bytes && (1..=16).contains(&jobs),
        "invalid preparation parameters"
    );
    let parts: Vec<_> = p
        .ranges
        .iter()
        .flat_map(|r| {
            image[r.offset..r.offset + r.length]
                .chunks(p.range_bytes)
                .enumerate()
                .map(move |(i, b)| (r.offset + i * p.range_bytes, b))
        })
        .collect();
    #[cfg(target_arch = "wasm32")]
    return parts
        .into_iter()
        .map(|(offset, b)| compress(offset, b))
        .collect();
    #[cfg(not(target_arch = "wasm32"))]
    std::thread::scope(|scope| {
        let handles: Vec<_> = parts
            .chunks(parts.len().div_ceil(jobs))
            .map(|group| {
                scope.spawn(move || {
                    group
                        .iter()
                        .map(|(offset, bytes)| compress(*offset, bytes))
                        .collect::<Result<Vec<_>>>()
                })
            })
            .collect();
        let mut output = Vec::with_capacity(parts.len());
        for handle in handles {
            output.extend(
                handle
                    .join()
                    .ok()
                    .context("compression worker panicked")??,
            );
        }
        Ok(output)
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    use flate2::read::ZlibDecoder;
    use proptest::prelude::*;
    proptest! {
     #[test]
     fn deflate_preserves_padding(data in proptest::collection::vec(any::<u8>(),1..4097)){
      let chunk=compress(8192,&data).unwrap();let mut actual=Vec::new();ZlibDecoder::new(&chunk.compressed[..]).read_to_end(&mut actual).unwrap();
      prop_assert_eq!(&actual[..data.len()],&data[..]);prop_assert!(actual[data.len()..].iter().all(|v|*v==255));
      prop_assert_eq!(actual.len(),data.len().next_multiple_of(4));
     }
    }
    #[test]
    fn parallel_output_is_ordered_and_identical() {
        let data: Vec<_> = (0..260001usize)
            .map(|i| (i.wrapping_mul(47) >> 3) as u8)
            .collect();
        let manifest = serde_json::json!({"target":"esp-idf/wio-tracker-l2","version":1,"format":"esp32s3-factory-bin","address":0,"sizeBytes":data.len(),"sha256":"a".repeat(64),"baud":115200,"writePolicy":"selected-ranges","erasePolicy":"touched-sectors","ranges":[{"offset":0,"length":69632},{"offset":77824,"length":data.len()-77824}],"rangeBytes":65536});
        let p = crate::plan::parse(&serde_json::to_vec(&manifest).unwrap()).unwrap();
        let a = prepare(&data, &p, 1).unwrap();
        let b = prepare(&data, &p, 4).unwrap();
        assert_eq!(a.len(), b.len());
        for (x, y) in a.iter().zip(&b) {
            assert_eq!(x.offset, y.offset);
            assert_eq!(x.compressed, y.compressed);
        }
    }
}
