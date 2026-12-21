//! Sequential batch action runner with per-target failure isolation.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BatchAction {
    Start,
    Stop,
}

impl BatchAction {
    pub const fn as_str(self) -> &'static str {
        match self {
            BatchAction::Start => "start",
            BatchAction::Stop => "stop",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BatchTarget {
    pub id: String,
    pub label: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BatchFailure {
    pub id: String,
    pub label: String,
    pub error: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BatchProgress {
    pub action: BatchAction,
    pub done: usize,
    pub total: usize,
    pub failures: Vec<BatchFailure>,
}

pub fn batch_error_message<E: std::fmt::Display>(error: E) -> String {
    error.to_string()
}

pub fn run_batch<F, P>(
    action: BatchAction,
    targets: &[BatchTarget],
    mut run: F,
    mut on_progress: P,
) -> BatchProgress
where
    F: FnMut(&BatchTarget, BatchAction) -> Result<(), String>,
    P: FnMut(&BatchProgress),
{
    let mut failures: Vec<BatchFailure> = Vec::new();
    let total = targets.len();
    let mut done = 0usize;
    for target in targets {
        if let Err(error) = run(target, action) {
            failures.push(BatchFailure {
                id: target.id.clone(),
                label: target.label.clone(),
                error,
            });
        }
        done += 1;
        on_progress(&BatchProgress {
            action,
            done,
            total,
            failures: failures.clone(),
        });
    }
    BatchProgress {
        action,
        done,
        total,
        failures,
    }
}

pub fn run_batch_silent<F>(
    action: BatchAction,
    targets: &[BatchTarget],
    run: F,
) -> BatchProgress
where
    F: FnMut(&BatchTarget, BatchAction) -> Result<(), String>,
{
    run_batch(action, targets, run, |_| {})
}

#[cfg(test)]
mod tests {
    use super::*;

    fn targets() -> Vec<BatchTarget> {
        vec![
            BatchTarget {
                id: "a".into(),
                label: "兔子一号".into(),
            },
            BatchTarget {
                id: "b".into(),
                label: "兔子二号".into(),
            },
            BatchTarget {
                id: "c".into(),
                label: "兔子三号".into(),
            },
        ]
    }

    #[test]
    fn starts_every_target_in_order_and_reports_progress() {
        let targets = targets();
        let mut calls = Vec::new();
        let mut progress: Vec<BatchProgress> = Vec::new();
        let result = run_batch(
            BatchAction::Start,
            &targets,
            |target, _action| {
                calls.push(target.id.clone());
                Ok(())
            },
            |item| progress.push(item.clone()),
        );
        assert_eq!(calls, vec!["a", "b", "c"]);
        assert_eq!(
            result,
            BatchProgress {
                action: BatchAction::Start,
                done: 3,
                total: 3,
                failures: vec![],
            }
        );
        assert_eq!(
            progress
                .iter()
                .map(|item| format!("{}/{}", item.done, item.total))
                .collect::<Vec<_>>(),
            vec!["1/3", "2/3", "3/3"]
        );
        assert!(progress
            .iter()
            .all(|item| item.action == BatchAction::Start && item.failures.is_empty()));
    }

    #[test]
    fn failed_target_is_isolated_and_does_not_abort_later_targets() {
        let targets = targets();
        let mut calls = Vec::new();
        let mut progress: Vec<BatchProgress> = Vec::new();
        let result = run_batch(
            BatchAction::Stop,
            &targets,
            |target, _action| {
                calls.push(target.id.clone());
                if target.id == "b" {
                    return Err("缺少 account_key".into());
                }
                Ok(())
            },
            |item| progress.push(item.clone()),
        );
        assert_eq!(calls, vec!["a", "b", "c"]);
        assert_eq!(result.done, 3);
        assert_eq!(
            result.failures,
            vec![BatchFailure {
                id: "b".into(),
                label: "兔子二号".into(),
                error: "缺少 account_key".into(),
            }]
        );
        assert_eq!(
            progress
                .iter()
                .map(|item| item.failures.len())
                .collect::<Vec<_>>(),
            vec![0, 1, 1]
        );
        assert_eq!(progress[1].failures[0].id, "b");
        assert_eq!(progress[2].failures[0].error, "缺少 account_key");
    }

    #[test]
    fn runner_is_strictly_sequential_and_uses_requested_action() {
        let targets = targets();
        let mut events = Vec::new();
        let result = run_batch_silent(BatchAction::Start, &targets, |target, action| {
            events.push(format!("start:{}:{}", action.as_str(), target.id));
            events.push(format!("finish:{}", target.id));
            Ok(())
        });
        assert_eq!(
            events,
            vec![
                "start:start:a",
                "finish:a",
                "start:start:b",
                "finish:b",
                "start:start:c",
                "finish:c"
            ]
        );
        assert!(result.failures.is_empty());
        assert_eq!(result.action, BatchAction::Start);
    }

    #[test]
    fn string_failures_become_readable_rows_and_error_helper_formats_errors() {
        let targets = vec![targets()[0].clone()];
        let result = run_batch_silent(BatchAction::Start, &targets, |_, _| {
            Err("plain failure".into())
        });
        assert_eq!(result.failures.len(), 1);
        assert_eq!(result.failures[0].error, "plain failure");
        assert_eq!(batch_error_message("boom"), "boom");
        let io_error = std::io::Error::new(std::io::ErrorKind::Other, "io boom");
        assert_eq!(batch_error_message(io_error), "io boom");
    }
}
