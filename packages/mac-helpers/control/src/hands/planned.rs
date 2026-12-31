use super::*;
use crate::page::{differs, goes_on, may_begin, same_part, step_of, Step};

const SETTLED_WITHIN: Duration = Duration::from_millis(1500);

pub(super) struct Left {
    reading: u64,
    nodes: Vec<Node>,
}

struct Begun {
    reading: u64,
    step: Step,
    element: Element,
    value: Option<String>,
    before: Vec<Node>,
}

impl Hands {
    pub(super) fn step(&mut self, call: Call) -> Result<String, Failed> {
        let left = self.left.take();
        let target = match &call {
            Call::Press(target) | Call::PressChecked(target) | Call::PressFinal(target) | Call::PressEnter(target) => target.clone(),
            Call::PressEnterFinal { app, name, element, .. } | Call::LookFinal { app, name, element, .. } | Call::PressSamePlace { app, name, element, .. } | Call::TypeText { app, name, element, .. } | Call::Scroll { app, name, element, .. } => Target { app: app.clone(), name: name.clone(), element: element.clone() },
            Call::ListWindows(_) | Call::ReadWindow(_) | Call::SwitchTo { .. } | Call::CloseWindow { .. } | Call::OpenApp { .. } | Call::InPlan(_) => {
                let done = self.done(call);
                self.same_page = done.is_ok().then_some(false);
                return done;
            }
        };
        if !is_allowed(true) {
            return self.done(call);
        }
        let held_in = self.held_in(&target.element);
        let begun = match self.begin(&target, &call, left) {
            Ok(begun) => begun,
            Err(why) => return self.told(Err(why), held_in),
        };
        let only_looks = matches!(call, Call::LookFinal { .. });
        let done = self.carry_out(call);
        if only_looks && done.is_ok() {
            self.same_page = Some(true);
            self.left = Some(Left { reading: begun.reading, nodes: begun.before });
            return self.told(done, held_in);
        }
        if let Ok(Did::Acted(what, _)) = &done {
            if let Some(nodes) = self.stays(&begun) {
                self.same_page = Some(true);
                self.left = Some(Left { reading: begun.reading, nodes });
                return Ok((*what).to_string());
            }
        }
        self.same_page = done.is_ok().then_some(false);
        self.told(done, held_in)
    }

    fn begin(&mut self, target: &Target, call: &Call, left: Option<Left>) -> Result<Begun, Failed> {
        let (id, n) = element_id(&target.element).ok_or_else(changed)?;
        let before = self.page_now(id).ok_or_else(changed)?;
        let seen = self.readings.iter().find(|r| r.id == id).ok_or_else(changed)?;
        let last = left.as_ref().filter(|left| left.reading == id).map_or(&seen.nodes, |left| &left.nodes);
        if !may_begin(&seen.nodes, last, &before) {
            return Err(changed());
        }
        let now = seen.nodes.get(n).and_then(|node| same_part(node, &before)).ok_or_else(changed)?;
        self.is_on_now = !now.marks.contains(&"disabled");
        if !self.is_on_now {
            return failed("turned_off", TURNED_OFF);
        }
        let held = self.held(target)?;
        let step = match call {
            Call::TypeText { .. } => Step::Typed,
            Call::Press(_) | Call::PressChecked(_) => held.element.lineage().map_or(Step::Leads, |line| step_of(&line.own, &line.above)),
            _ => Step::Leads,
        };
        Ok(Begun { reading: id, value: held.element.text("AXValue"), element: held.element.clone(), step, before })
    }

    fn stays(&mut self, begun: &Begun) -> Option<Vec<Node>> {
        if begun.step == Step::Leads {
            return None;
        }
        let since = Instant::now();
        sleep(SETTLE);
        let mut last = self.page_now(begun.reading)?;
        while since.elapsed() < SETTLED_WITHIN {
            sleep(SETTLE);
            let now = self.page_now(begun.reading)?;
            let settled = !differs(&last, &now);
            last = now;
            if !settled || (begun.step == Step::Set && begun.element.text("AXValue") == begun.value) {
                continue;
            }
            let seen = self.readings.iter().find(|r| r.id == begun.reading)?;
            if goes_on(&begun.step, &seen.nodes, &begun.before, &last) {
                return Some(last);
            }
            if differs(&begun.before, &last) {
                return None;
            }
        }
        None
    }

    fn page_now(&mut self, reading: u64) -> Option<Vec<Node>> {
        let (now, _) = self.see().ok()?;
        let seen = self.readings.iter().find(|r| r.id == reading)?;
        (now.whole && seen.whole && now.sight.shows_the_same_page(&seen.sight)).then_some(now.nodes)
    }
}
