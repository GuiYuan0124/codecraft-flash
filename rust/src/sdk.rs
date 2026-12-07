//! Versioned JSON boundary shared by the in-process native and WebAssembly bindings.
use crate::{error, execute, plan, provision};
use anyhow::{bail, ensure, Context, Result};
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
    error::scope(|| dispatch_inner(request, image))
}
fn dispatch_inner(request: &[u8], image: &[u8]) -> Result<Value> {
    let q: Request =
        serde_json::from_slice(request).with_context(|| error::INVALID_REQUEST.failure())?;
    ensure!(
        !q.port.is_empty() && !q.port.contains("://"),
        error::INVALID_REQUEST.failure()
    );
    if q.op.starts_with("arduino-") {
        return crate::arduino::run(&q.op, q.target.as_deref().unwrap_or(""), &q.port, image);
    }
    let chip_name;
    let mut result = if q.op == "probe" {
        chip_name = plan::chip_name(q.target.as_deref().unwrap_or(""))?;
        crate::diagnostics::stage("connect", "Identify device");
        let (capacity, (vid, pid), retries) =
            execute::probe_details(&q.port, q.target.as_deref().unwrap_or(""))?;
        json!({"status":"identified","chip":chip_name,"capacityBytes":capacity,"connectionRetries":retries,"usb":{"usbVendorId":vid,"usbProductId":pid}})
    } else {
        let mut p = plan::parse(&serde_json::to_vec(&q.manifest)?)?;
        chip_name = plan::chip_name(p.target())?;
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
            _ => bail!(error::INVALID_REQUEST.failure()),
        }
    };
    let engine = if cfg!(target_arch = "wasm32") {
        "wasm"
    } else {
        "native"
    };
    result["backend"] = json!(format!(
        "rust-{engine}-{}",
        chip_name.to_ascii_lowercase().replace('-', "")
    ));
    result["chip"] = json!(chip_name);
    Ok(result)
}
