//! The startup task of an MSIX package: starting the app at sign in. The Microsoft Store build
//! uses it because a packaged app's writes to the Run key stay in its private registry.
//! Every call fails, or answers false, outside a package.

use napi::bindgen_prelude::*;
use napi_derive::napi;

#[cfg(windows)]
mod imp {
    use windows::core::{Result, HSTRING};
    use windows::ApplicationModel::Activation::ActivationKind;
    use windows::ApplicationModel::{AppInstance, StartupTask, StartupTaskState};

    pub(super) fn is_on(state: StartupTaskState) -> bool {
        matches!(
            state,
            StartupTaskState::Enabled | StartupTaskState::EnabledByPolicy
        )
    }

    fn task(id: &str) -> Result<StartupTask> {
        StartupTask::GetAsync(&HSTRING::from(id))?.join()
    }

    pub fn enabled(id: &str) -> Result<bool> {
        Ok(is_on(task(id)?.State()?))
    }

    pub fn set(id: &str, enabled: bool) -> Result<bool> {
        let task = task(id)?;
        if enabled {
            return Ok(is_on(task.RequestEnableAsync()?.join()?));
        }
        task.Disable()?;
        Ok(is_on(task.State()?))
    }

    pub fn launched() -> bool {
        AppInstance::GetActivatedEventArgs()
            .and_then(|args| args.Kind())
            .is_ok_and(|kind| kind == ActivationKind::StartupTask)
    }
}

#[cfg(not(windows))]
mod imp {
    const UNSUPPORTED: &str = "Startup tasks are only available on Windows";

    pub fn enabled(_id: &str) -> Result<bool, &'static str> {
        Err(UNSUPPORTED)
    }

    pub fn set(_id: &str, _enabled: bool) -> Result<bool, &'static str> {
        Err(UNSUPPORTED)
    }

    pub fn launched() -> bool {
        false
    }
}

/// Reads the task, after changing it when `change` is set.
pub struct StartupTaskCall {
    id: String,
    change: Option<bool>,
}

impl Task for StartupTaskCall {
    type Output = bool;
    type JsValue = bool;
    fn compute(&mut self) -> Result<Self::Output> {
        match self.change {
            Some(enabled) => imp::set(&self.id, enabled),
            None => imp::enabled(&self.id),
        }
        .map_err(|e| Error::from_reason(format!("startup task {}: {e}", self.id)))
    }
    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

/// Whether the package's startup task is on. Runs on the libuv pool: the call waits for Windows.
#[napi(ts_return_type = "Promise<boolean>")]
pub fn startup_task_enabled(task_id: String) -> AsyncTask<StartupTaskCall> {
    AsyncTask::new(StartupTaskCall {
        id: task_id,
        change: None,
    })
}

/// Turns the task on or off and resolves to whether it is on now. Windows refuses to turn on a
/// task the user or a policy turned off, so the answer can differ from the request.
#[napi(ts_return_type = "Promise<boolean>")]
pub fn set_startup_task(task_id: String, enabled: bool) -> AsyncTask<StartupTaskCall> {
    AsyncTask::new(StartupTaskCall {
        id: task_id,
        change: Some(enabled),
    })
}

/// Whether Windows started this process through a startup task.
#[napi]
pub fn launched_by_startup_task() -> bool {
    imp::launched()
}

#[cfg(all(test, windows))]
mod tests {
    use super::imp;
    use windows::ApplicationModel::StartupTaskState;

    #[test]
    fn only_the_enabled_states_count_as_on() {
        assert!(imp::is_on(StartupTaskState::Enabled));
        assert!(imp::is_on(StartupTaskState::EnabledByPolicy));
        assert!(!imp::is_on(StartupTaskState::Disabled));
        assert!(!imp::is_on(StartupTaskState::DisabledByUser));
        assert!(!imp::is_on(StartupTaskState::DisabledByPolicy));
    }

    #[test]
    fn outside_a_package_it_fails_instead_of_crashing() {
        assert!(imp::enabled("VozellaStartup").is_err());
        assert!(!imp::launched());
    }
}
