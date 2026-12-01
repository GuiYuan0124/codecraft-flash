//! Versioned JSON boundary shared by the in-process native and WebAssembly bindings.
use crate::{execute, plan, provision};
use anyhow::{bail, ensure, Result};
use serde::Deserialize;
use serde_json::{json, Value};
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    op: String,
    port: String,
    manifest: Option<Value>,
    target: Option<String>,
    #[serde(default)]
    readback: bool,
    write_block_bytes: Option<usize>,
    values: Option<Value>,
    nonce: Option<String>,
    #[serde(default)]
    verify_reboot: bool,
}
pub fn dispatch(request: &[u8], image: &[u8]) -> Result<Value> {
    let q: Request = serde_json::from_slice(request)?;
    ensure!(
        !q.port.is_empty() && !q.port.contains("://"),
        "confirmed serial port required"
    );
    let mut result = if q.op == "probe" {
        let (capacity, (vid, pid), retries) =
            execute::probe_details(&q.port, q.target.as_deref().unwrap_or(""))?;
        json!({"status":"identified","chip":"ESP32-S3","capacityBytes":capacity,"connectionRetries":retries,"usb":{"usbVendorId":vid,"usbProductId":pid}})
    } else {
        let mut p = plan::parse(&serde_json::to_vec(&q.manifest)?)?;
        if let Some(n) = q.write_block_bytes {
            p = p.with_native_write_block(n)?;
        }
        match q.op.as_str() {
            "config" => provision::configure(
                &p,
                &q.port,
                &q.values.unwrap_or_default(),
                q.nonce.as_deref().unwrap_or(""),
                q.verify_reboot,
            )?,
            "flash" | "verify" => {
                let mode = if q.op == "flash" {
                    execute::Operation::Flash
                } else {
                    execute::Operation::Verify
                };
                let result = serde_json::to_value(execute::run_bytes(
                    &p, image, &q.port, mode, q.readback, 4,
                )?)?;
                let mut receipt = serde_json::to_value(&p)?;
                receipt
                    .as_object_mut()
                    .unwrap()
                    .extend(result.as_object().unwrap().clone());
                receipt["retries"] = result["writeRetries"].clone();

                receipt
            }
            _ => bail!("unknown SDK operation"),
        }
    };
    result["backend"] = json!(if cfg!(target_arch = "wasm32") {
        "rust-wasm-esp32s3"
    } else {
        "rust-native-esp32s3"
    });
    Ok(result)
}
