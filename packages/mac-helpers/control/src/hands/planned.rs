use super::*;
use crate::place::field_for;
use crate::page::{differs, goes_on, may_begin, went_out, same_part, step_of, Step};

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
    target: Node,
    before: Vec<Node>,
}

impl Hands {
    pub(super) fn step(&mut self, call: Call, order: StepIs) -> Result<String, Failed> {
        let left = self.left.take();
        let target = match &call {
            Call::Press(target) | Call::PressChecked(target) | Call::PressFinal(target) | Call::PressEnter(target) => target.clone(),
            Call::PressEnterFinal { app, name, element, .. } | Call::LookFinal { app, name, element, .. } | Call::PressSamePlace { app, name, element, .. } | Call::TypeText { app, name, element, .. } | Call::Scroll { app, name, element, .. } => Target { app: app.clone(), name: name.clone(), element: element.clone() },
            Call::ListWindows(_) | Call::ReadWindow(_) | Call::SwitchTo { .. } | Call::CloseWindow { .. } | Call::OpenApp { .. } | Call::InPlan(..) => {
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
            Ok(Some(begun)) => begun,
            Ok(None) => {
                let done = self.done(call);
                self.same_page = done.is_ok().then_some(false);
                return done;
            }
            Err(why) => return self.told(Err(why), held_in),
        };
        let may_send = match &call {
            Call::PressEnterFinal { .. } => Some(true),
            Call::PressSamePlace { text, .. } => Some(text.is_some()),
            Call::PressFinal(_) => Some(false),
            _ => None,
        };
        let only_looks = matches!(call, Call::LookFinal { .. });
        let done = self.carry_out(call);
        let nothing_pressed = matches!(&done, Err(Failed { code: "second_look", .. }));
        if nothing_pressed || (only_looks && done.is_ok()) {
            self.same_page = done.is_ok().then_some(true);
            self.left = Some(Left { reading: begun.reading, nodes: begun.before });
            return self.told(done, held_in);
        }
        if let (Ok(Did::Acted(what, _)), StepIs::Any) = (&done, order) {
            if let Some(nodes) = self.stays(&begun) {
                self.same_page = Some(true);
                self.left = Some(Left { reading: begun.reading, nodes });
                return Ok((*what).to_string());
            }
        }
        self.same_page = done.is_ok().then_some(false);
        let acted = matches!(done, Ok(Did::Acted(..)));
        let field = may_send.filter(|_| acted).and_then(|by_enter| field_for(&begun.before, begun.target.n, by_enter));
        self.before = Some(begun.before.clone());
        let told = self.told(done, held_in);
        let now = self.readings.back().filter(|now| self.readings.iter().find(|r| r.id == begun.reading).is_some_and(|seen| now.id != seen.id && now.sight.shows_the_same_page(&seen.sight)));
        self.went_out = field.zip(now).is_some_and(|(field, now)| went_out(&begun.before, field, &now.nodes));
        told
    }

    fn begin(&mut self, target: &Target, call: &Call, left: Option<Left>) -> Result<Option<Begun>, Failed> {
        let (id, n) = element_id(&target.element).ok_or_else(changed)?;
        let (now, _) = self.see()?;
        let seen = self.readings.iter().find(|r| r.id == id).ok_or_else(changed)?;
        if !now.sight.shows_the_same_page(&seen.sight) {
            return Err(changed());
        }
        let left = left.filter(|left| left.reading == id);
        if !(now.whole && seen.whole) {
            return if left.is_none() { Ok(None) } else { Err(changed()) };
        }
        let before = now.nodes;
        let last = left.as_ref().map_or(&seen.nodes, |left| &left.nodes);
        if !may_begin(&seen.nodes, last, &before) {
            return Err(changed());
        }
        let target_now = seen.nodes.get(n).and_then(|node| same_part(&seen.nodes, node, &before)).ok_or_else(changed)?.clone();
        self.is_on_now = !target_now.marks.contains(&"disabled");
        if !self.is_on_now {
            return failed("turned_off", TURNED_OFF);
        }
        let held = self.held(target)?;
        if !now.sight.element(target_now.n).is_some_and(|e| e.is(held.element)) {
            return Err(changed());
        }
        let step = match call {
            Call::TypeText { .. } => Step::Typed,
            Call::Press(_) | Call::PressChecked(_) => held.element.lineage().map_or(Step::Leads, |line| step_of(&line.own, &line.above)),
            _ => Step::Leads,
        };
        Ok(Some(Begun { reading: id, target: target_now, value: held.element.text("AXValue"), element: held.element.clone(), step, before }))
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
            if goes_on(&begun.step, &begun.target, &seen.nodes, &begun.before, &last) {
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
