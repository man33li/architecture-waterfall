//! One bounded host request selects projections, never arbitrary flow/swarm operations.
use crate::{flow, guide, store, swarm};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Section {
    Memory,
    Workers,
    Verification,
    Plans,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    include: Vec<Section>,
    query: Option<String>,
    // Supplied by the host. Product IDs and worker session IDs are distinct.
    run: Option<String>,
    session: Option<String>,
}

#[derive(Default, Serialize)]
pub(crate) struct Inspection {
    #[serde(skip_serializing_if = "Option::is_none")]
    memory: Option<guide::Context>,
    #[serde(skip_serializing_if = "Option::is_none")]
    workers: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    verification: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    plans: Option<Value>,
}

fn project(mut records: Value, fields: &[&str]) -> Result<Value> {
    for record in records.as_array_mut().ok_or("expected rows")? {
        record
            .as_object_mut()
            .ok_or("expected object")?
            .retain(|name, _| fields.contains(&name.as_str()));
    }
    Ok(records)
}

pub(crate) fn read(root: &Path, bytes: &[u8]) -> Result<Inspection> {
    let Request {
        include,
        query,
        run,
        session,
    } = serde_json::from_slice(bytes).map_err(|_| "invalid inspection fields")?;
    if include.is_empty()
        || include.len() > 4
        || include
            .iter()
            .enumerate()
            .any(|(i, s)| include[..i].contains(s))
    {
        return Err("select one or more distinct inspection sections".into());
    }
    let mut reply = Inspection::default();
    if include.contains(&Section::Memory) {
        reply.memory = Some(guide::context(root, query.as_deref(), false)?);
    } else if query.is_some() {
        return Err("query requires memory".into());
    }
    let workers = include.contains(&Section::Workers);
    let verification = include.contains(&Section::Verification);
    let plans = include.contains(&Section::Plans);
    if workers {
        reply.workers = Some(Value::Null);
    }
    if verification {
        reply.verification = Some(Value::Null);
    }
    if !(plans || workers && session.is_some() || verification && run.is_some()) {
        return Ok(reply);
    }
    let db = &mut store::open(root)?;
    if let Some(run) = run.filter(|_| verification) {
        // Revalidate before discovery: invalidation can reopen a previously proven run.
        reply.verification = Some(flow::run(root, db, json!({"run":run,"op":"verification"}))?);
    }
    if plans {
        let mut index = flow::run(root, db, json!({"run":"index","op":"list"}))?;
        reply.plans = Some(project(index["plans"].take(), &["run", "phase", "goal"])?);
    }
    if let Some(session) = session.filter(|_| workers) {
        let mut status = swarm::run(root, db, json!({"run":session,"op":"status"}))?;
        reply.workers = Some(project(
            status["workers"].take(),
            &["worker", "read", "write", "uses", "defines", "drift"],
        )?);
    }
    Ok(reply)
}
