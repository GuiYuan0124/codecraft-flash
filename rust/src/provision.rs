//! Identity-bound application configuration, shared by both SDK bindings.
use crate::{
    host,
    plan::{profile, Plan, Provision},
};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Map, Value};
use std::{
    io::{ErrorKind, Read, Write},
    time::{Duration, Instant},
};

fn values(plan: &Plan, input: &Value) -> Result<Map<String, Value>> {
    let submitted = input
        .as_object()
        .context("configuration must be an object")?;
    ensure!(
        submitted
            .keys()
            .all(|k| plan.fields.iter().any(|f| f.key == *k)),
        "unknown configuration key"
    );
    let mut typed = Map::new();
    for f in &plan.fields {
        let required = f.required.unwrap_or(false);
        let Some(v) = submitted.get(&f.key).or(f.default.as_ref()) else {
            ensure!(!required, "missing required field {}", f.key);
            continue;
        };
        ensure!(
            match f.kind.as_str() {
                "string" => v.as_str().is_some_and(|s| !required || !s.is_empty()),
                "integer" => v
                    .as_i64()
                    .is_some_and(|n| n.unsigned_abs() <= 9_007_199_254_740_991),
                _ => false,
            },
            "invalid field {}",
            f.key
        );
        typed.insert(f.key.clone(), v.clone());
    }
    Ok(typed)
}
fn exchange(
    port: &mut host::Port,
    id: &str,
    op: &'static str,
    vals: Option<&Map<String, Value>>,
) -> Result<Value> {
    crate::diagnostics::stage(op, op);
    let mut req = json!({"id":id,"op":op});
    if let Some(v) = vals {
        req["values"] = json!(v);
    }
    let mut raw = serde_json::to_vec(&req)?;
    ensure!(raw.len() <= 8192, "configuration exceeds limit");
    raw.push(b'\n');
    port.write_all(&raw)?;
    let end = Instant::now() + Duration::from_secs(5);
    let mut buf = Vec::new();
    let mut chunk = [0; 4096];
    while Instant::now() < end {
        crate::monitor::poll()?;
        let n = match port.read(&mut chunk) {
            Ok(n) => n,
            Err(e) if matches!(e.kind(), ErrorKind::TimedOut | ErrorKind::Interrupted) => continue,
            Err(e) => return Err(e.into()),
        };
        buf.extend_from_slice(&chunk[..n]);
        while let Some(newline) = buf.iter().position(|b| *b == b'\n') {
            let reply = serde_json::from_slice::<Value>(&buf[..newline]);
            buf.drain(..=newline);
            if let Ok(v) = reply {
                if v["id"] == id {
                    ensure!(v["ok"] == true, "device rejected {op}");
                    return Ok(v);
                }
            }
        }
        ensure!(buf.len() <= 32768, "configuration response exceeds limit");
    }
    bail!("{op} timed out")
}
fn identity(v: &Value, s: &Provision) -> Result<String> {
    ensure!(
        v["app_id"] == s.app_id
            && v["protocol"] == s.protocol
            && v["schema_version"] == s.schema_version,
        "running application identity mismatch"
    );
    Ok(v["boot_id"].as_str().unwrap_or("").to_owned())
}
pub(crate) fn configure(
    plan: &Plan,
    path: &str,
    input: &Value,
    nonce: &str,
    reboot: bool,
) -> Result<Value> {
    let s = plan
        .config
        .as_ref()
        .context("firmware has no declared configuration protocol")?;
    ensure!(
        (16..=64).contains(&nonce.len())
            && nonce.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'),
        "invalid request nonce"
    );
    let typed = values(plan, input)?;
    let profile = profile(plan.target())?;
    crate::diagnostics::stage("connect", "Open the application serial port");
    let (mut port, usb) = host::open(path, &profile, s.baud_rate)?;
    let info = exchange(&mut port, &format!("{nonce}-1"), "config.info", None)?;
    let first = identity(&info, s)?;
    if reboot {
        ensure!(!first.is_empty(), "application lacks boot identity");
    }
    let ack = exchange(&mut port, &format!("{nonce}-2"), "config.set", Some(&typed))?;
    ensure!(
        ack["saved"] == true,
        "device did not confirm persistent storage"
    );
    if !reboot {
        return Ok(json!({"status":"saved","fields":typed.len(),"rebootVerified":false}));
    }
    crate::diagnostics::stage("reset", "Restart the application to verify persistence");
    host::lines(&mut port, false, true)?;
    std::thread::sleep(Duration::from_millis(120));
    host::lines(&mut port, false, false)?;
    drop(port);
    std::thread::sleep(Duration::from_secs(1));
    let (mut port, next_usb) = host::open(path, &profile, s.baud_rate)?;
    ensure!(usb == next_usb, "serial identity changed during reboot");
    let next = identity(
        &exchange(&mut port, &format!("{nonce}-3"), "config.info", None)?,
        s,
    )?;
    ensure!(
        !next.is_empty() && first != next,
        "application reboot not observed"
    );
    let got = exchange(&mut port, &format!("{nonce}-4"), "config.get", None)?;
    ensure!(
        got["values"] == Value::Object(typed.clone()),
        "Persistent configuration mismatch"
    );
    Ok(json!({"status":"saved","fields":typed.len(),"rebootVerified":true}))
}
