mod agreement;
mod planning;

use agreement::{Agreement, Brief};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::fmt::Write;
use std::fs::{self, File, Metadata};
use std::path::Path;

#[cfg(unix)]
use std::os::unix::fs::MetadataExt;

type Result<T, E = Box<dyn std::error::Error>> = std::result::Result<T, E>;
const VERSION: i64 = 1;
const TEXT: usize = 4096;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
enum Op {
    List {},
    Status {},
    Verification {},
    Records {},
    Discuss {
        topic: Option<String>,
        #[serde(default)]
        questions: Vec<planning::Question>,
        #[serde(default)]
        remove: Vec<String>,
    },
    Answer {
        id: String,
        answer: String,
    },
    Revise {
        reason: String,
    },
    Approve {},
    Plan(Box<Plan>),
    Step {
        id: String,
        state: State,
        reason: Option<String>,
    },
    Candidate {},
    Check {
        candidate: String,
        criterion: usize,
        passed: bool,
        evidence: String,
    },
    Replan {
        reason: String,
    },
    Fix {
        reason: String,
    },
    Blocked {
        reason: String,
    },
    Resume {},
}

#[derive(Default, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Plan {
    goal: String,
    artifact: String,
    criteria: Vec<String>,
    design: String,
    inputs: Vec<String>,
    #[serde(default)]
    checks: Vec<String>,
    #[serde(default)]
    steps: Vec<Step>,
    #[serde(default)]
    decisions: Vec<Decision>,
    #[serde(default)]
    contracts: Vec<Contract>,
    #[serde(skip_serializing_if = "Option::is_none")]
    brief: Option<Box<Brief>>,
    #[serde(skip_serializing)]
    builders: Option<Box<agreement::BuilderPaths>>,
}

#[derive(PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Step {
    id: String,
    title: String,
    kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    parent: Option<String>,
    #[serde(default)]
    after: Vec<String>,
    #[serde(default)]
    check: String,
}

#[derive(PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Decision {
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    decision: String,
    why: String,
    revisit: String,
}

impl Decision {
    fn key(&self) -> (bool, &str) {
        (
            self.id.is_some(),
            self.id.as_deref().unwrap_or(&self.decision),
        )
    }
}

#[derive(PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Contract {
    id: String,
    files: Vec<String>,
    rule: String,
}

#[derive(Clone, Copy, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum State {
    #[default]
    Ready,
    Waiting,
    Blocked,
    Done,
}

#[derive(Clone, Default, PartialEq, Deserialize, Serialize)]
struct Progress {
    state: State,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
}

#[derive(Deserialize, Serialize)]
struct Candidate {
    token: String,
    digest: String,
}

#[derive(Deserialize, Serialize)]
struct Receipt {
    criterion: usize,
    passed: bool,
    evidence: String,
}

// One current plan per run, one progress slot per step and one result per criterion.
#[derive(Default, Deserialize, Serialize)]
struct Snapshot {
    revision: u64,
    plan: Plan,
    #[serde(skip_serializing_if = "Option::is_none")]
    planning: Option<Agreement>,
    progress: Vec<Progress>,
    blocked: Option<String>,
    replan: bool,
    reason: Option<String>,
    candidate: Option<Candidate>,
    receipts: Vec<Receipt>,
}

fn id(value: &str) -> Result<()> {
    if matches!(value, "" | "." | "..")
        || value.len() > 96
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
    {
        return Err("expected a 1–96 byte identifier using letters, digits, _, . or -".into());
    }
    Ok(())
}

fn text(value: &str, limit: usize) -> Result<()> {
    if value.trim().is_empty()
        || value.len() > limit
        || value
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
    {
        return Err(format!(
            "expected nonblank text of at most {limit} bytes without control codes"
        )
        .into());
    }
    Ok(())
}

fn file_info(root: &Path, path: &str) -> Result<Option<Metadata>> {
    if path.is_empty()
        || path.len() > 1024
        || path.contains('\\')
        || path.chars().any(char::is_control)
        || !Path::new(path).is_relative()
        || path.split('/').any(|part| matches!(part, "" | "." | ".."))
    {
        return Err("expected a clean project-relative file path".into());
    }
    let mut current = root.to_path_buf();
    let mut parts = path.split('/').peekable();
    while let Some(part) = parts.next() {
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(info) if parts.peek().is_none() && info.is_file() => return Ok(Some(info)),
            Ok(info) if parts.peek().is_some() && info.is_dir() => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            _ => return Err("expected accessible project files without symlinks".into()),
        }
    }
    unreachable!()
}

fn same_file(a: &Metadata, b: &Metadata) -> bool {
    #[cfg(unix)]
    if (a.dev(), a.ino(), a.mode(), a.ctime(), a.ctime_nsec())
        != (b.dev(), b.ino(), b.mode(), b.ctime(), b.ctime_nsec())
    {
        return false;
    }
    a.len() == b.len() && a.modified().ok() == b.modified().ok()
}

// Indent literal project text and commands so they cannot become Markdown syntax.
fn field(out: &mut String, name: &str, value: &str) {
    let mut lines = value.split(['\r', '\n']);
    writeln!(out, "    {name}: {}", lines.next().unwrap_or_default()).unwrap();
    for line in lines {
        writeln!(out, "        {line}").unwrap();
    }
}

impl Plan {
    fn files(&self) -> impl Iterator<Item = &str> {
        let mut seen = HashSet::new();
        std::iter::once(&self.artifact)
            .filter(|p| !p.is_empty())
            .chain(&self.inputs)
            .chain(self.contracts.iter().flat_map(|c| &c.files))
            .map(String::as_str)
            .filter(move |path| seen.insert(*path))
    }

    fn validate(&self, root: &Path) -> Result<()> {
        text(&self.goal, 16384)?;
        text(&self.design, 16384)?;
        if let Some(brief) = &self.brief {
            brief.validate()?;
        }
        if !(1..=64).contains(&self.criteria.len()) || self.criteria.len() != self.checks.len() {
            return Err("provide 1–64 criteria and, if configured, one check per criterion".into());
        }
        if self.inputs.len() > 256
            || (self.artifact.is_empty() && self.inputs.is_empty() && self.contracts.is_empty())
        {
            return Err("bind at least one project file; provide at most 256 inputs".into());
        }
        if self.steps.len() > 256 || self.contracts.len() > 64 || self.decisions.len() > 64 {
            return Err("limit the plan to 256 steps, 64 contracts and 64 decisions".into());
        }
        for criterion in &self.criteria {
            text(criterion, TEXT)?;
        }
        for check in self
            .checks
            .iter()
            .chain(self.steps.iter().map(|s| &s.check))
        {
            if !check.is_empty() {
                text(check, TEXT)?;
            }
        }
        for s in &self.steps {
            id(&s.id)?;
            text(&s.title, 1024)?;
            if !matches!(s.kind.as_str(), "feature" | "milestone" | "task") {
                return Err("expected feature, milestone or task".into());
            }
        }
        let mut contracts = HashSet::new();
        for c in &self.contracts {
            id(&c.id)?;
            text(&c.rule, TEXT)?;
            if !contracts.insert(&c.id) || !(1..=64).contains(&c.files.len()) {
                return Err("use unique contract IDs and 1–64 files per contract".into());
            }
            let mut paths = HashSet::new();
            if c.files.iter().any(|path| !paths.insert(path)) {
                return Err("duplicate file in contract".into());
            }
        }
        let mut decisions = HashSet::new();
        for d in &self.decisions {
            if let Some(key) = &d.id {
                id(key)?;
            }
            text(&d.decision, TEXT)?;
            text(&d.why, TEXT)?;
            text(&d.revisit, TEXT)?;
            if !decisions.insert(d.key()) {
                return Err("duplicate decision".into());
            }
        }
        for file in self.files() {
            file_info(root, file)?;
        }
        Ok(())
    }

    fn digest(&self, root: &Path) -> Result<String> {
        let mut hash = blake3::Hasher::new();
        let mut pinned = Vec::new();
        for path in self.files() {
            let info = file_info(root, path)?.ok_or("missing artifact, input or contract file")?;
            let file = File::open(root.join(path))?;
            if !same_file(&info, &file.metadata()?) {
                return Err("file changed while opening candidate".into());
            }
            hash.update(&(path.len() as u64).to_le_bytes())
                .update(path.as_bytes());
            hash.update(&info.len().to_le_bytes());
            // On Unix bind the observation window too: a write and restore or
            // replacement must not earn a pass. A harmless touch can also retire proof.
            #[cfg(unix)]
            hash.update(&info.mode().to_le_bytes())
                .update(&info.dev().to_le_bytes())
                .update(&info.ino().to_le_bytes())
                .update(&info.ctime().to_le_bytes())
                .update(&info.ctime_nsec().to_le_bytes());
            hash.update_reader(file)?;
            pinned.push((path, info));
        }
        for (path, info) in pinned {
            if !file_info(root, path)?.is_some_and(|now| same_file(&info, &now)) {
                return Err("files changed while reading candidate".into());
            }
        }
        Ok(hash.finalize().to_hex().to_string())
    }

    fn records(&self, revision: u64) -> String {
        let mut out = format!("# PRD · revision {revision}\n\n");
        field(&mut out, "Goal", &self.goal);
        field(
            &mut out,
            "Deliverable",
            if self.artifact.is_empty() {
                "Integrated source"
            } else {
                &self.artifact
            },
        );
        if let Some(brief) = &self.brief {
            brief.render(&mut out);
        }
        for (i, criterion) in self.criteria.iter().enumerate() {
            field(&mut out, &format!("Acceptance {i}"), criterion);
        }
        out.push_str("\n# TRD\n\n");
        field(&mut out, "Design", &self.design);
        for input in &self.inputs {
            field(&mut out, "Input", input);
        }
        for (i, check) in self.checks.iter().enumerate() {
            field(
                &mut out,
                &format!("Check {i}"),
                if check.is_empty() { "Manual" } else { check },
            );
        }
        for s in &self.steps {
            field(&mut out, &format!("{} {}", s.kind, s.id), &s.title);
            if let Some(parent) = &s.parent {
                field(&mut out, "  Parent", parent);
            }
            if !s.after.is_empty() {
                field(&mut out, "  After", &s.after.join(", "));
            }
            if !s.check.is_empty() {
                field(&mut out, "  Check", &s.check);
            }
        }
        for c in &self.contracts {
            field(&mut out, &format!("Contract {}", c.id), &c.rule);
            for path in &c.files {
                field(&mut out, "  File", path);
            }
        }
        for (i, d) in self.decisions.iter().enumerate() {
            writeln!(out, "\n# ADR {}\n", i + 1).unwrap();
            if let Some(id) = &d.id {
                field(&mut out, "ID", id);
            }
            field(&mut out, "Decision", &d.decision);
            field(&mut out, "Why", &d.why);
            field(&mut out, "Revisit", &d.revisit);
        }
        out
    }
}

// Each step has a start and finish. An ancestor's prerequisites gate its entire
// subtree; its finish joins all children. One DAG catches mixed cycles too.
fn project(steps: &[Step], progress: &mut [Progress]) -> Result<()> {
    let ids: HashMap<_, _> = steps
        .iter()
        .enumerate()
        .map(|(i, s)| (&s.id, i * 2))
        .collect();
    if ids.len() != steps.len() {
        return Err("duplicate step ID".into());
    }
    let mut needs = vec![Vec::new(); steps.len() * 2];
    for (i, step) in steps.iter().enumerate() {
        let start = i * 2;
        needs[start + 1].push(start);
        if let Some(parent) = &step.parent {
            let parent = *ids.get(parent).ok_or("unknown parent step")?;
            needs[start].push(parent);
            needs[parent + 1].push(start + 1);
        }
        let mut seen = HashSet::new();
        for dep in &step.after {
            if !seen.insert(dep) {
                return Err("duplicate step dependency".into());
            }
            needs[start].push(*ids.get(dep).ok_or("unknown step dependency")? + 1);
        }
    }
    fn visit(
        node: usize,
        needs: &[Vec<usize>],
        seen: &mut [bool],
        done: &mut [Option<bool>],
        steps: &[Step],
        progress: &mut [Progress],
    ) -> Result<bool> {
        if let Some(result) = done[node] {
            return Ok(result);
        }
        if std::mem::replace(&mut seen[node], true) {
            return Err("cycle in step hierarchy or prerequisites".into());
        }
        let mut ready = true;
        for &dep in &needs[node] {
            ready &= visit(dep, needs, seen, done, steps, progress)?;
        }
        if node % 2 == 1 {
            let p = &mut progress[node / 2];
            if p.state != State::Blocked {
                if !ready {
                    *p = Progress {
                        state: State::Waiting,
                        reason: None,
                    };
                } else if needs[node].len() > 1 && steps[node / 2].check.is_empty() {
                    p.state = State::Done;
                } else if p.state == State::Waiting {
                    p.state = State::Ready;
                }
            }
            ready = p.state == State::Done;
        }
        done[node] = Some(ready);
        Ok(ready)
    }
    let mut seen = vec![false; needs.len()];
    let mut done = vec![None; needs.len()];
    for node in 0..needs.len() {
        visit(node, &needs, &mut seen, &mut done, steps, progress)?;
    }
    Ok(())
}

impl Snapshot {
    fn phase(&self) -> &'static str {
        if self.revision == 0 {
            "Idle"
        } else if self.replan || self.pending() {
            "Plan"
        } else if self.candidate.is_none() || self.progress.iter().any(|p| p.state != State::Done) {
            "Build"
        } else if self.receipts.len() == self.plan.criteria.len() && self.blocked.is_none() {
            "Proven"
        } else {
            "Verify"
        }
    }

    fn next(&self) -> String {
        if let Some(agreement) = &self.planning {
            if let Some(action) = agreement.next() {
                return action;
            }
        }
        if self.revision == 0 || self.replan {
            return "Plan the product and its acceptance criteria".into();
        }
        for (s, p) in self.plan.steps.iter().zip(&self.progress) {
            if p.state == State::Ready {
                return format!("{}: {}", s.id, s.title);
            }
        }
        let mut manual = None;
        for (i, command) in self.plan.checks.iter().enumerate() {
            if self.receipts.iter().any(|r| r.passed && r.criterion == i) {
                continue;
            }
            if !command.is_empty() {
                let action = if self.candidate.is_some() {
                    "Verify"
                } else {
                    "Pin candidate and verify"
                };
                return format!("{action} {i}: {}", self.plan.criteria[i]);
            }
            if manual.is_none() {
                manual = Some(i);
            }
        }
        for (s, p) in self.plan.steps.iter().zip(&self.progress) {
            if p.state == State::Blocked {
                return format!(
                    "Unblock {}: {}",
                    s.id,
                    p.reason.as_ref().unwrap_or(&s.title)
                );
            }
        }
        if self.candidate.is_none() {
            return "Integrate and pin the candidate".into();
        }
        if let Some(reason) = &self.blocked {
            return format!("Blocked: {reason}");
        }
        if let Some(i) = manual {
            return format!("Manual observation {i}: {}", self.plan.criteria[i]);
        }
        "Review the integrated result against the user's goal".into()
    }

    // Project only the acceptance frontier. No candidate token, raw command,
    // human answers, or receipt text crosses the inspection boundary.
    fn verification(&self, run: &str) -> Value {
        if self.revision == 0 {
            return Value::Null;
        }
        let mut passed = Vec::new();
        let mut remaining = Vec::new();
        if !self.pending() && !self.replan {
            let mut receipts = self.receipts.iter().peekable();
            for (i, outcome) in self.plan.criteria.iter().enumerate() {
                if receipts
                    .next_if(|r| r.criterion == i)
                    .is_some_and(|r| r.passed)
                {
                    passed.push(i);
                } else {
                    remaining.push(json!({
                        "criterion":i, "outcome":outcome, "manual":self.plan.checks[i].is_empty()
                    }));
                }
            }
        }
        json!({"run":run, "revision":self.revision, "phase":self.phase(), "next":self.next(),
            "blocked":self.blocked, "passed":passed, "remaining":remaining})
    }

    fn view(&self, run: &str, records: bool) -> Result<Value> {
        if records {
            let mut markdown = String::new();
            if let Some(agreement) = &self.planning {
                markdown = agreement.records(self.revision);
            }
            if !self.plan.goal.is_empty() && !self.pending() {
                markdown.push_str(&self.plan.records(self.revision));
            }
            return Ok(json!({"markdown":markdown}));
        }
        let mut status = serde_json::to_value(&self.plan)?;
        for (step, p) in status["steps"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .zip(&self.progress)
        {
            step["state"] = json!(p.state);
            if let Some(reason) = &p.reason {
                step["reason"] = json!(reason);
            }
        }
        if let Some(agreement) = &self.planning {
            if self.pending() {
                status["goal"] = json!(agreement.topic());
            }
            status["planning"] = agreement.view()?;
        }
        status["run"] = json!(run);
        status["revision"] = json!(self.revision);
        status["phase"] = json!(self.phase());
        status["blocked"] = json!(self.blocked);
        status["reason"] = json!(self.reason);
        status["candidate"] = json!(self.candidate.as_ref().map(|c| &c.token));
        status["receipts"] = json!(self.receipts);
        status["passed"] = self
            .receipts
            .iter()
            .filter(|r| r.passed)
            .map(|r| json!(r.criterion))
            .collect();
        status["next"] = json!(self.next());
        Ok(status)
    }

    fn invalidate(&mut self, reason: Option<String>) {
        self.candidate = None;
        self.receipts.clear();
        self.reason = reason;
    }

    fn stale(&self, root: &Path) -> bool {
        self.candidate.as_ref().is_some_and(|c| {
            !self
                .plan
                .digest(root)
                .is_ok_and(|digest| digest == c.digest)
        })
    }

    fn install(&mut self, mut plan: Plan, root: &Path) -> Result<()> {
        plan.validate(root)?;
        // Decisions are keyed amendments, not a replacement for the existing ADRs.
        let mut amended = false;
        for change in std::mem::take(&mut plan.decisions) {
            if let Some(old) = self
                .plan
                .decisions
                .iter_mut()
                .find(|d| d.key() == change.key())
            {
                amended |= *old != change;
                *old = change;
            } else {
                self.plan.decisions.push(change);
                amended = true;
            }
        }
        if self.plan.decisions.len() > 64 {
            return Err("limit the plan to 64 decisions".into());
        }
        let decisions = std::mem::take(&mut self.plan.decisions);
        let prior_brief = self.plan.brief.take();
        let changed_terms = self.pending();
        if !self.replan && !changed_terms && !amended && plan == self.plan {
            self.plan.decisions = decisions;
            self.plan.brief = prior_brief;
            return Ok(());
        }
        plan.decisions = decisions;
        plan.brief = plan.brief.or(prior_brief);
        let mut previous: HashMap<_, _> = self
            .plan
            .steps
            .iter()
            .zip(std::mem::take(&mut self.progress))
            .map(|(s, p)| (&s.id, (s, p)))
            .collect();
        let parents: HashSet<_> = self
            .plan
            .steps
            .iter()
            .filter_map(|s| s.parent.as_ref())
            .collect();
        let mut progress = Vec::with_capacity(plan.steps.len());
        for step in &plan.steps {
            // A completed group must rejoin its children; it may now be a leaf.
            let state = match previous.remove(&step.id) {
                Some((old, p))
                    if !changed_terms
                        && old == step
                        && self.plan.goal == plan.goal
                        && !(p.state == State::Done && parents.contains(&step.id)) =>
                {
                    p
                }
                _ => Progress::default(),
            };
            progress.push(state);
        }
        project(&plan.steps, &mut progress)?;
        self.progress = progress;
        self.plan = plan;
        self.revision += 1;
        self.replan = false;
        self.invalidate(None);
        Ok(())
    }

    fn apply(&mut self, op: Op, root: &Path, db: &Connection) -> Result<()> {
        match op {
            Op::Discuss {
                topic,
                questions,
                remove,
            } => {
                let discussion = self.planning.get_or_insert_with(Agreement::default);
                if discussion.dialogue.revise(topic, questions, remove)? {
                    self.reopen();
                }
            }
            Op::Answer { id, answer } => {
                let discussion = self.planning.as_mut().ok_or("no active discussion")?;
                if discussion.dialogue.answer(&id, &answer)? {
                    self.reopen();
                }
            }
            Op::Revise { reason } => {
                text(&reason, TEXT)?;
                let agreement = self.planning.as_mut().ok_or("no draft to revise")?;
                agreement.request_changes(reason)?;
                self.revision += 1;
            }
            Op::Approve {} => {
                let draft = self
                    .planning
                    .as_mut()
                    .ok_or("no draft to agree to")?
                    .take_draft()?;
                self.install(*draft, root)?;
                self.planning.as_mut().unwrap().agree();
            }
            Op::Plan(plan) => self.submit(plan, root)?,
            _ if self.pending() => {
                return Err(
                    "product choices still open; resolve this scope before tracking delivery"
                        .into(),
                );
            }
            _ if self.revision == 0 => return Err("plan this run first".into()),
            Op::Blocked { reason } => {
                text(&reason, TEXT)?;
                self.blocked = Some(reason);
            }
            Op::Resume {} => self.blocked = None,
            Op::Replan { reason } => {
                text(&reason, TEXT)?;
                if !self.replan {
                    self.revision += 1;
                }
                self.invalidate(Some(reason));
                self.replan = true;
            }
            _ if self.replan => return Err("update the plan before returning to Build".into()),
            Op::Fix { reason } => {
                text(&reason, TEXT)?;
                self.invalidate(Some(reason));
            }
            Op::Step { id, state, reason } => {
                if state == State::Waiting {
                    return Err("waiting is derived from prerequisites".into());
                }
                if let Some(reason) = &reason {
                    text(reason, TEXT)?;
                }
                let i = self
                    .plan
                    .steps
                    .iter()
                    .position(|s| s.id == id)
                    .ok_or("unknown step")?;
                let before = std::mem::replace(&mut self.progress[i], Progress { state, reason });
                project(&self.plan.steps, &mut self.progress)?;
                if state == State::Done && self.progress[i].state != State::Done {
                    return Err("finish prerequisites and children first".into());
                }
                // Finishing unrelated steps does not erase checks on unchanged files.
                if before.state == State::Done && self.progress[i].state != State::Done {
                    self.invalidate(None);
                }
            }
            Op::Candidate {} => {
                let digest = self.plan.digest(root)?;
                let token =
                    db.query_row("SELECT lower(hex(randomblob(16)))", [], |row| row.get(0))?;
                self.invalidate(None);
                self.candidate = Some(Candidate { token, digest });
            }
            Op::Check {
                candidate,
                criterion,
                passed,
                evidence,
            } => {
                if self.candidate.as_ref().is_none_or(|c| c.token != candidate) {
                    return Err("expected the current candidate token".into());
                }
                if criterion >= self.plan.criteria.len() {
                    return Err("unknown acceptance criterion".into());
                }
                text(&evidence, TEXT)?;
                if !passed {
                    self.invalidate(Some(format!("Criterion {criterion} failed")));
                }
                let receipt = Receipt {
                    criterion,
                    passed,
                    evidence,
                };
                match self
                    .receipts
                    .binary_search_by_key(&criterion, |r| r.criterion)
                {
                    Ok(i) => self.receipts[i] = receipt,
                    Err(i) => self.receipts.insert(i, receipt),
                }
            }
            Op::List {} | Op::Records {} | Op::Status {} | Op::Verification {} => unreachable!(),
        }
        Ok(())
    }
}

fn load(db: &Connection, run: &str) -> Result<Snapshot> {
    let row: Option<(i64, String)> = db
        .query_row(
            "SELECT version, data FROM flow_runs WHERE run = ?",
            [run],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    match row {
        None => Ok(Snapshot::default()),
        Some((VERSION, data)) => Ok(serde_json::from_str(&data)?),
        Some(_) => Err("unsupported flow snapshot version".into()),
    }
}

fn list(db: &Connection) -> Result<Value> {
    // Discovery is metadata-only. Opening an individual run revalidates its proof.
    let mut stmt = db.prepare("SELECT run, phase,
        CASE WHEN json_extract(data,'$.planning.state') IN ('exploring','proposed')
             THEN coalesce(json_extract(data,'$.planning.draft.goal'),json_extract(data,'$.planning.dialogue.topic'))
             ELSE json_extract(data,'$.plan.goal') END,
        json_extract(data,'$.revision'), json_extract(data,'$.blocked'), json_extract(data,'$.planning.state')
        FROM flow_runs WHERE (phase = 'Proven') = ? AND version = ? ORDER BY seq DESC LIMIT 8")?;
    let mut recent = |proven: bool| {
        stmt.query_map(params![proven, VERSION], |r| Ok(json!({
            "run": r.get::<_, String>(0)?, "phase": r.get::<_, String>(1)?, "goal": r.get::<_, String>(2)?,
            "revision": r.get::<_, i64>(3)?, "blocked": r.get::<_, Option<String>>(4)?,
            "planning": r.get::<_, Option<String>>(5)?
        })))?.collect::<rusqlite::Result<Vec<_>>>()
    };
    // Earlier builds stored only a hint that the developer had supplied a brief.
    let prior = db.table_exists(None, "project_inception")?
        && db.query_row("SELECT EXISTS(SELECT 1 FROM project_inception)", [], |r| {
            r.get::<_, bool>(0)
        })?;
    Ok(json!({"plans":recent(false)?, "lastProven":recent(true)?, "priorBrief":prior}))
}

fn save(db: &Connection, run: &str, snapshot: &Snapshot) -> Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO flow_runs(run, version, phase, data) VALUES(?, ?, ?, ?)",
        params![
            run,
            VERSION,
            snapshot.phase(),
            serde_json::to_string(snapshot)?
        ],
    )?;
    Ok(())
}

fn mutate(
    tx: &mut Transaction<'_>,
    snapshot: &mut Snapshot,
    root: &Path,
    run: &str,
    op: Op,
    expected: Option<u64>,
) -> Result<()> {
    if expected.is_some_and(|revision| snapshot.revision != revision) {
        return Err("plan revision changed; refresh the run before updating it".into());
    }
    let installing = matches!(op, Op::Plan(_) | Op::Approve {});
    if expected.is_none()
        && (matches!(
            op,
            Op::Discuss { .. } | Op::Answer { .. } | Op::Approve {} | Op::Revise { .. }
        ) || matches!(&op, Op::Plan(p) if p.brief.is_some() || snapshot.planning.is_some()))
    {
        return Err("supply the current expectedRevision for planning changes".into());
    }
    snapshot.apply(op, root, tx)?;
    if !installing || snapshot.pending() {
        return save(tx, run, snapshot);
    }
    // Roll back a partially installed mapping, not an earlier stale invalidation.
    let update = tx.savepoint()?;
    let links = snapshot.plan.contracts.iter().flat_map(|c| {
        c.files
            .iter()
            .map(move |file| (file.as_str(), c.id.as_str(), c.rule.as_str()))
    });
    crate::swarm::set_contracts(&update, run, links)?;
    save(&update, run, snapshot)?;
    update.commit()?;
    Ok(())
}

pub(crate) fn run(root: &Path, db: &mut Connection, mut request: Value) -> Result<Value> {
    let Some(Value::String(run)) = request.as_object_mut().and_then(|o| o.remove("run")) else {
        return Err("expected a run ID".into());
    };
    id(&run)?;
    let expected = request
        .as_object_mut()
        .and_then(|o| o.remove("expectedRevision"))
        .map(|v| {
            v.as_u64()
                .ok_or("expectedRevision must be a nonnegative integer")
        })
        .transpose()?;
    let has_checks = request.get("checks").is_some();
    let mut op: Op = serde_json::from_value(request)
        .map_err(|_| "invalid flow request; check operation, fields and types")?;
    if let Op::Plan(plan) = &mut op {
        if !has_checks {
            plan.checks.resize(plan.criteria.len(), String::new());
        }
    }
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS flow_runs (
        seq INTEGER PRIMARY KEY, run TEXT NOT NULL UNIQUE, version INTEGER NOT NULL,
        phase TEXT NOT NULL, data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS flow_recent ON flow_runs(version, (phase = 'Proven'), seq DESC)",
    )?;
    if matches!(op, Op::List {}) {
        return list(db);
    }
    let records = matches!(op, Op::Records {});
    let verification = matches!(op, Op::Verification {});
    let query = records || verification || matches!(op, Op::Status {});
    let render = |snapshot: &Snapshot| {
        if verification {
            Ok(snapshot.verification(&run))
        } else {
            snapshot.view(&run, records)
        }
    };
    let observed = if query {
        let snapshot = load(db, &run)?;
        if !snapshot.stale(root) {
            return render(&snapshot);
        }
        snapshot.candidate.map(|c| c.token)
    } else {
        None
    };
    let mut tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut snapshot = load(&tx, &run)?;
    let stale = observed.is_some_and(|token| {
        snapshot
            .candidate
            .as_ref()
            .is_some_and(|c| c.token == token)
    }) || snapshot.stale(root);
    if stale {
        // Persist only the independently observed invalidation if the request fails.
        snapshot.invalidate(Some("Candidate files changed or became unavailable".into()));
        save(&tx, &run, &snapshot)?;
    }
    let result = if query {
        Ok(())
    } else if stale && matches!(op, Op::Check { .. }) {
        Err("stale candidate; pin and check the integrated files again".into())
    } else {
        mutate(&mut tx, &mut snapshot, root, &run, op, expected)
    };
    tx.commit()?;
    result?;
    render(&snapshot)
}
