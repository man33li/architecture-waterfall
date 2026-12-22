use super::{Result, field, id, text};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

const QUESTIONS: usize = 32;
const FIELD: usize = 1024;
const TOTAL: usize = 32 * 1024;

#[derive(Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Dialogue {
    pub topic: String,
    pub questions: Vec<Question>,
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Question {
    pub id: String,
    pub question: String,
    pub why: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recommendation: Option<String>,
    #[serde(default)]
    pub after: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
}

impl Question {
    fn validate_definition(&mut self) -> Result<()> {
        id(&self.id)?;
        text(&self.question, FIELD)?;
        text(&self.why, FIELD)?;
        if let Some(value) = &self.recommendation {
            text(value, FIELD)?;
        }
        if self.answer.is_some() {
            return Err("question definitions cannot supply developer answers".into());
        }
        if self.after.len() >= QUESTIONS {
            return Err("at most 31 prerequisites per question".into());
        }
        // Prerequisite order does not change the decision.
        self.after.sort_unstable();
        if self.after.windows(2).any(|pair| pair[0] == pair[1]) {
            return Err("duplicate question prerequisite".into());
        }
        Ok(())
    }

    fn same_definition(&self, other: &Self) -> bool {
        self.id == other.id
            && self.question == other.question
            && self.why == other.why
            && self.recommendation == other.recommendation
            && self.after == other.after
    }
}

// Preview the final graph before committing anything. A changed answer counts
// toward the limit, but is not stable for any of its old dependents.
fn resets(
    topic: &str,
    questions: &[&Question],
    change: Option<(&str, &str)>,
) -> Result<Vec<usize>> {
    let mut bytes = topic.len();
    let mut stable = HashMap::with_capacity(questions.len());
    let mut reset = Vec::new();
    while stable.len() < questions.len() {
        let before = stable.len();
        for (i, q) in questions.iter().enumerate() {
            if stable.contains_key(&q.id) || q.after.iter().any(|key| !stable.contains_key(key)) {
                continue;
            }
            bytes += q.id.len()
                + q.question.len()
                + q.why.len()
                + q.recommendation.as_ref().map_or(0, String::len)
                + q.after.iter().map(String::len).sum::<usize>();
            let ready = q.after.iter().all(|key| stable[key]);
            let replacement = change.filter(|(key, _)| *key == q.id);
            if let Some((_, answer)) = replacement {
                if !ready {
                    return Err("answer the prerequisites first".into());
                }
                bytes += answer.len();
            } else if let Some(answer) = &q.answer {
                if ready {
                    bytes += answer.len();
                } else {
                    reset.push(i);
                }
            }
            stable.insert(&q.id, ready && replacement.is_none() && q.answer.is_some());
        }
        if before == stable.len() {
            return Err("missing prerequisite or cycle in discussion questions".into());
        }
    }
    if bytes > TOTAL {
        return Err("limit discussion text, IDs and answers to 32 KiB total".into());
    }
    Ok(reset)
}

impl Dialogue {
    pub(super) fn revise(
        &mut self,
        topic: Option<String>,
        mut questions: Vec<Question>,
        remove: Vec<String>,
    ) -> Result<bool> {
        let title = topic.as_deref().unwrap_or(&self.topic);
        text(title, FIELD)?;
        if !self.topic.is_empty() && title != self.topic {
            return Err("start a new discussion for a different topic".into());
        }
        if questions.len() > QUESTIONS || remove.len() > QUESTIONS {
            return Err("limit discussion to 32 questions".into());
        }
        let mut seen = HashSet::new();
        for q in &mut questions {
            q.validate_definition()?;
            if !seen.insert(&q.id) || remove.contains(&q.id) {
                return Err("define or remove each question ID only once".into());
            }
        }
        questions.retain(|q| !self.questions.iter().any(|old| old.same_definition(q)));
        if title == self.topic && questions.is_empty() && remove.is_empty() {
            return Ok(false);
        }

        let mut merged: Vec<_> = self.questions.iter().collect();
        for key in &remove {
            let i = merged
                .iter()
                .position(|q| &q.id == key)
                .ok_or("unknown or repeated question removal")?;
            merged.remove(i);
        }
        let mut slots = Vec::with_capacity(questions.len());
        for q in &questions {
            if let Some(i) = merged.iter().position(|old| old.id == q.id) {
                slots.push(i);
                merged[i] = q;
            } else {
                slots.push(merged.len());
                merged.push(q);
            }
        }
        if merged.len() > QUESTIONS {
            return Err("limit discussion to 32 questions".into());
        }
        let reset = resets(title, &merged, None)?;

        if let Some(topic) = topic {
            self.topic = topic;
        }
        self.questions.retain(|q| !remove.contains(&q.id));
        for (i, q) in slots.into_iter().zip(questions) {
            if i == self.questions.len() {
                self.questions.push(q);
            } else {
                self.questions[i] = q;
            }
        }
        for i in reset {
            self.questions[i].answer = None;
        }
        Ok(true)
    }

    pub(super) fn answer(&mut self, key: &str, answer: &str) -> Result<bool> {
        text(answer, FIELD)?;
        let index = self
            .questions
            .iter()
            .position(|q| q.id == key)
            .ok_or("unknown discussion question")?;
        if self.questions[index].answer.as_deref() == Some(answer) {
            return Ok(false);
        }
        let graph: Vec<_> = self.questions.iter().collect();
        for i in resets(&self.topic, &graph, Some((key, answer)))? {
            self.questions[i].answer = None;
        }
        self.questions[index].answer = Some(answer.to_owned());
        Ok(true)
    }

    pub(super) fn frontier(&self) -> Vec<&Question> {
        self.questions
            .iter()
            .filter(|q| {
                q.answer.is_none()
                    && q.after.iter().all(|key| {
                        self.questions
                            .iter()
                            .any(|p| &p.id == key && p.answer.is_some())
                    })
            })
            .collect()
    }

    pub(super) fn settled(&self) -> bool {
        self.questions.iter().all(|q| q.answer.is_some())
    }

    pub(super) fn render(&self) -> String {
        let mut out = String::new();
        if !self.topic.is_empty() {
            field(&mut out, "Topic", &self.topic);
        }
        for q in &self.questions {
            let state = if q.answer.is_some() {
                "settled"
            } else {
                "open"
            };
            field(&mut out, &format!("[{state}] {}", q.id), &q.question);
            if let Some(answer) = &q.answer {
                field(&mut out, "  Answer", answer);
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn question(key: &str, after: &[&str]) -> Question {
        Question {
            id: key.into(),
            question: format!("Which {key}?"),
            why: "Affects scope".into(),
            recommendation: None,
            after: after.iter().map(|key| key.to_string()).collect(),
            answer: None,
        }
    }

    fn dialogue(questions: Vec<Question>) -> Dialogue {
        let mut d = Dialogue::default();
        assert!(d.revise(Some("Export".into()), questions, vec![]).unwrap());
        d
    }

    fn ready(d: &Dialogue) -> Vec<&str> {
        d.frontier().iter().map(|q| q.id.as_str()).collect()
    }

    #[test]
    fn editing_a_root_reopens_only_its_descendants() {
        let mut d = dialogue(vec![
            question("layout", &["format", "users"]),
            question("format", &["target"]),
            question("users", &[]),
            question("target", &[]),
        ]);
        assert_eq!(ready(&d), ["users", "target"]);
        assert!(d.answer("layout", "wide").is_err());
        d.answer("target", "web").unwrap();
        assert_eq!(ready(&d), ["format", "users"]);
        d.answer("format", "PDF").unwrap();
        assert_eq!(ready(&d), ["users"]);
        d.answer("users", "all").unwrap();
        d.answer("layout", "wide").unwrap();
        assert!(!d.answer("target", "web").unwrap());
        let same = question("layout", &["users", "format"]);
        assert!(!d.revise(None, vec![same], vec![]).unwrap());
        assert!(d.settled());

        assert!(d.answer("target", "mobile").unwrap());
        assert_eq!(ready(&d), ["format"]);
        d.answer("format", "PDF").unwrap();
        assert_eq!(ready(&d), ["layout"]);
        assert_eq!(d.questions[2].answer.as_deref(), Some("all"));
    }

    #[test]
    fn redefining_and_pruning_branches_preserves_unrelated_answers() {
        let mut d = dialogue(vec![
            question("old", &[]),
            question("scope", &["old"]),
            question("format", &["scope"]),
            question("cost", &[]),
        ]);
        for key in ["old", "scope", "format", "cost"] {
            d.answer(key, "yes").unwrap();
        }
        let update = vec![question("new", &[]), question("scope", &[])];
        d.revise(None, update, vec!["old".into()]).unwrap();
        assert_eq!(ready(&d), ["scope", "new"]);
        d.answer("scope", "no").unwrap();
        assert_eq!(ready(&d), ["format", "new"]);
        assert_eq!(d.questions[2].answer.as_deref(), Some("yes"));
    }

    #[test]
    fn invalid_edits_leave_the_dialogue_untouched() {
        let mut d = dialogue(vec![question("a", &[]), question("b", &["a"])]);
        d.answer("a", "yes").unwrap();
        let before = serde_json::to_value(&d).unwrap();
        let mut forged = question("a", &[]);
        forged.answer = Some("yes".into());
        for update in [
            vec![forged],
            vec![question("a", &["b"])],
            vec![question("a", &["x"])],
            vec![question("a", &[]), question("a", &[])],
            vec![question("b", &["a", "a"])],
            vec![question("", &[])],
        ] {
            assert!(d.revise(None, update, vec![]).is_err());
        }
        assert!(d.revise(None, vec![], vec!["a".into()]).is_err());
        let replace = vec![question("b", &[])];
        assert!(d.revise(None, replace, vec!["b".into()]).is_err());
        assert!(d.revise(Some("Import".into()), vec![], vec![]).is_err());
        assert!(d.answer("a", " \n").is_err());
        assert_eq!(serde_json::to_value(&d).unwrap(), before);
    }

    #[test]
    fn limits_apply_to_the_merged_dialogue_in_utf8_bytes() {
        let mut d = dialogue(vec![]);
        assert!(d.settled());
        let definitions = (0..QUESTIONS)
            .map(|i| {
                let mut q = question(&format!("q{i:02}"), &[]);
                q.question = "x".repeat(FIELD - q.id.len() - q.why.len() - 1);
                q
            })
            .collect();
        d.revise(None, definitions, vec![]).unwrap();
        let extra = vec![question("extra", &[])];
        assert!(d.revise(None, extra, vec![]).is_err());
        let room = QUESTIONS - d.topic.len();
        let fits = "é".repeat(room / 2);
        d.answer("q00", &fits).unwrap();
        assert!(d.answer("q01", "x").is_err());
        assert_eq!(d.questions[0].answer.as_ref(), Some(&fits));
        assert!(d.questions[1].answer.is_none());
        d.revise(None, vec![], vec!["q31".into()]).unwrap();
        assert!(d.answer("q00", &"é".repeat(FIELD / 2 + 1)).is_err());
    }

    #[test]
    fn rendered_record_is_literal_and_does_not_replay_suggestions() {
        let mut q = question("target", &[]);
        q.recommendation = Some("web".into());
        let mut d = dialogue(vec![q]);
        assert!(d.render().contains("[open] target"));
        d.answer("target", "mobile\r# Heading\n```code").unwrap();
        let record = d.render();
        assert!(record.contains("[settled] target"));
        assert!(record.contains("mobile"));
        assert!(!record.contains("web"));
        assert!(record.lines().all(|line| line.starts_with("    ")));
    }
}
