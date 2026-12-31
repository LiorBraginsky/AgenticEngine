use super::*;
use crate::page::{differs, goes_on, is_where_it_was, step_of, Step};

const SETTLED_WITHIN: Duration = Duration::from_millis(1500);

struct Begun {
    reading: u64,
    pid: i32,
    step: Step,
    element: Element,
    value: Option<String>,
    before: Option<Vec<Node>>,
}

impl Hands {
    pub(super) fn step(&mut self, call: Call) -> Result<String, Failed> {
        let target = match &call {
            Call::Press(target) | Call::PressChecked(target) => target.clone(),
            Call::TypeText { app, name, element, .. } => Target { app: app.clone(), name: name.clone(), element: element.clone() },
            _ => {
                let done = self.done(call);
                self.same_page = done.is_ok().then_some(false);
                return done;
            }
        };
        if !is_allowed(true) {
            return self.done(call);
        }
        let held_in = self.held_in(&target.element);
        let begun = match self.begin(&target, matches!(call, Call::TypeText { .. })) {
            Ok(begun) => begun,
            Err(why) => return self.told(Err(why), held_in),
        };
        let done = self.carry_out(call);
        let sure = matches!(done, Ok(Did::Acted(..)));
        if let Ok(Did::Acted(what, _)) = &done {
            if self.stays(&begun) {
                self.same_page = Some(true);
                return Ok((*what).to_string());
            }
        }
        if sure || matches!(done, Ok(Did::Unsure(..))) {
            self.same_page = Some(false);
        }
        self.told(done, held_in)
    }

    fn begin(&mut self, target: &Target, types: bool) -> Result<Begun, Failed> {
        let held = self.held(target)?;
        if !is_where_it_was(&held.node.role, &held.node.rect, &self.rect(&held)?) {
            return Err(changed());
        }
        let step = if types { Step::Typed } else { held.element.lineage().map_or(Step::Leads, |line| step_of(&line.own, &line.above)) };
        let reading = element_id(&target.element).ok_or_else(changed)?.0;
        let mut begun = Begun { reading, pid: held.sight.front.pid, value: held.element.text("AXValue"), element: held.element.clone(), step, before: None };
        if begun.step == Step::Pressed {
            begun.before = self.page_now(&begun);
        }
        Ok(begun)
    }

    fn stays(&mut self, begun: &Begun) -> bool {
        if begun.step == Step::Leads {
            return false;
        }
        let since = Instant::now();
        sleep(SETTLE);
        let Some(mut last) = self.page_now(begun) else { return false };
        while since.elapsed() < SETTLED_WITHIN {
            sleep(SETTLE);
            let Some(now) = self.page_now(begun) else { return false };
            let settled = !differs(&last, &now);
            last = now;
            if !settled || (begun.step == Step::Set && begun.element.text("AXValue") == begun.value) {
                continue;
            }
            let Some(seen) = self.readings.iter().find(|r| r.id == begun.reading) else { return false };
            if goes_on(&begun.step, &seen.nodes, begun.before.as_deref(), &last) {
                return true;
            }
            if begun.before.as_ref().map_or(true, |before| differs(before, &last)) {
                return false;
            }
        }
        false
    }

    fn page_now(&mut self, begun: &Begun) -> Option<Vec<Node>> {
        let (now, _) = self.see().ok()?;
        let seen = self.readings.iter().find(|r| r.id == begun.reading)?;
        (now.sight.front.pid == begun.pid && !now.blind && now.sight.shows_the_same_page(&seen.sight)).then_some(now.nodes)
    }
}
