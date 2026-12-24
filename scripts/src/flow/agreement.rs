use super::{Plan, Progress, Result, Snapshot, TEXT, field, planning::Dialogue, project, text};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::path::Path;

#[derive(PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Term {
    term: String,
    meaning: String,
}

#[derive(PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Brief {
    journey: String,
    #[serde(default)]
    non_goals: Vec<String>,
    #[serde(default)]
    avoid: Vec<String>,
    #[serde(default)]
    constraints: Vec<String>,
    #[serde(default)]
    assumptions: Vec<String>,
    #[serde(default)]
    alternatives: Vec<String>,
    #[serde(default)]
    terms: Vec<Term>,
    #[serde(skip_serializing_if = "Option::is_none")]
    readiness: Option<String>,
}

impl Brief {
    fn items(&self) -> [(&'static str, &[String]); 5] {
        [
            ("Out of scope", &self.non_goals),
            ("Avoid", &self.avoid),
            ("Constraint", &self.constraints),
            ("Assumption", &self.assumptions),
            ("Alternative", &self.alternatives),
        ]
    }

    pub(super) fn validate(&self) -> Result<()> {
        text(&self.journey, TEXT)?;
        if let Some(value) = &self.readiness {
            text(value, TEXT)?;
        }
        for (_, values) in self.items() {
            if values.len() > 16 {
                return Err("use at most 16 entries per brief section".into());
            }
            for value in values {
                text(value, 1024)?;
            }
        }
        let mut seen = HashSet::new();
        for t in &self.terms {
            text(&t.term, 96)?;
            text(&t.meaning, 1024)?;
            if !seen.insert(t.term.trim().to_lowercase()) || seen.len() > 32 {
                return Err("use at most 32 distinct glossary terms".into());
            }
        }
        Ok(())
    }

    pub(super) fn render(&self, out: &mut String) {
        field(out, "Journey", &self.journey);
        for (name, items) in self.items() {
            for item in items {
                field(out, name, item);
            }
        }
        for t in &self.terms {
            field(out, "Term", &t.term);
            field(out, "  Meaning", &t.meaning);
        }
        if let Some(value) = &self.readiness {
            field(out, "Builder perspective", value);
        }
    }
}

#[derive(Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum State {
    #[default]
    Exploring,
    Proposed,
    Agreed,
}

// Proposal data only. Granting access always requires the host's native UI.
#[derive(PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct BuilderPaths {
    #[serde(default)]
    read: Vec<String>,
    write: Vec<String>,
    #[serde(default)]
    create: Vec<String>,
}

#[derive(Default, Deserialize, Serialize)]
pub(super) struct Agreement {
    pub(super) dialogue: Dialogue,
    state: State,
    #[serde(skip_serializing_if = "Option::is_none")]
    draft: Option<Box<Plan>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    builders: Option<Box<BuilderPaths>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    feedback: Option<String>,
}

impl Agreement {
    pub(super) fn topic(&self) -> &str {
        self.draft
            .as_ref()
            .map_or(&self.dialogue.topic, |p| &p.goal)
    }

    pub(super) fn next(&self) -> Option<String> {
        match self.state {
            State::Agreed => None,
            State::Proposed => Some("Review the product brief with the developer".into()),
            State::Exploring => Some(if let Some(q) = self.dialogue.frontier().first() {
                format!("Clarify: {}", q.question)
            } else if self.feedback.is_some() {
                "Revise the brief using the developer's correction".into()
            } else {
                "Check the proposed journey, then present the brief".into()
            }),
        }
    }

    pub(super) fn view(&self) -> Result<Value> {
        let mut view = serde_json::to_value(self)?;
        view["frontier"] = self
            .dialogue
            .frontier()
            .into_iter()
            .map(|q| json!(q.id))
            .collect();
        Ok(view)
    }

    pub(super) fn records(&self, revision: u64) -> String {
        let state = match self.state {
            State::Agreed => "agreed",
            State::Exploring => "open",
            State::Proposed => "proposed (not agreed)",
        };
        let mut out = format!("# Product discussion · {state} · revision {revision}\n\n");
        out.push_str(&self.dialogue.render());
        if let Some(reason) = &self.feedback {
            field(&mut out, "Correction", reason);
        }
        out.push('\n');
        if let Some(draft) = &self.draft {
            out.push_str(&draft.records(revision));
        }
        out
    }

    pub(super) fn request_changes(&mut self, reason: String) -> Result<()> {
        if self.state != State::Proposed {
            return Err("no current proposal to revise".into());
        }
        self.state = State::Exploring;
        self.feedback = Some(reason);
        Ok(())
    }

    pub(super) fn take_draft(&mut self) -> Result<Box<Plan>> {
        if self.state != State::Proposed || !self.dialogue.settled() {
            return Err("agree only to a current proposal with settled questions".into());
        }
        self.draft.take().ok_or_else(|| "missing proposal".into())
    }

    pub(super) fn agree(&mut self) {
        self.state = State::Agreed;
        self.builders = None;
        self.feedback = None;
    }
}

impl Snapshot {
    pub(super) fn pending(&self) -> bool {
        self.planning
            .as_ref()
            .is_some_and(|a| a.state != State::Agreed)
    }

    pub(super) fn reopen(&mut self) {
        let discussion = self.planning.as_mut().unwrap();
        discussion.state = State::Exploring;
        discussion.draft = None;
        discussion.builders = None;
        self.revision += 1;
        self.invalidate(None);
    }

    pub(super) fn submit(&mut self, mut plan: Box<Plan>, root: &Path) -> Result<()> {
        let builders = plan.builders.take();
        if let Some(paths) = &builders {
            if plan.brief.is_none() {
                return Err("builder proposals require a reviewable brief".into());
            }
            for group in [&paths.read, &paths.write, &paths.create] {
                if group.len() > 12 {
                    return Err("limit builder proposals to 12 paths per operation".into());
                }
                for path in group {
                    text(path, 512)?;
                }
            }
        }
        let Some(agreement) = &mut self.planning else {
            if plan.brief.is_none() {
                return self.install(*plan, root);
            }
            let mut discussion = Agreement::default();
            discussion.dialogue.revise(
                Some(plan.goal.chars().take(256).collect()),
                vec![],
                vec![],
            )?;
            self.planning = Some(discussion);
            return self.propose(plan, builders, root);
        };
        if agreement.state == State::Agreed
            && self.plan.goal == plan.goal
            && self.plan.artifact == plan.artifact
            && self.plan.criteria == plan.criteria
            && (plan.brief.is_none() || plan.brief == self.plan.brief)
        {
            // A technical replan does not renegotiate the developer's product terms.
            plan.brief = None;
            return self.install(*plan, root);
        }
        if plan.brief.is_none() {
            return Err("include the product brief to review unsettled or changed terms".into());
        }
        if !agreement.dialogue.settled() {
            return Err(
                "resolve the remaining product questions before proposing this scope".into(),
            );
        }
        if agreement.draft.as_ref() == Some(&plan) {
            if agreement.feedback.is_some() {
                return Err("address the developer's correction before proposing again".into());
            }
            if agreement.builders == builders {
                return Ok(());
            }
        }
        self.propose(plan, builders, root)
    }

    fn propose(
        &mut self,
        plan: Box<Plan>,
        builders: Option<Box<BuilderPaths>>,
        root: &Path,
    ) -> Result<()> {
        plan.validate(root)?;
        project(
            &plan.steps,
            &mut vec![Progress::default(); plan.steps.len()],
        )?;
        let agreement = self.planning.as_mut().unwrap();
        agreement.state = State::Proposed;
        agreement.draft = Some(plan);
        agreement.builders = builders;
        agreement.feedback = None;
        self.revision += 1;
        self.invalidate(None);
        Ok(())
    }
}
