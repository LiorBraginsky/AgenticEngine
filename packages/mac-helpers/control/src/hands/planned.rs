use super::typing::in_field;
use super::*;
use crate::listing::is_own_field;
use crate::place::field_for;
use crate::page::{differs, goes_on, may_begin, pauses_after, same_part, step_of, Pauses, Step};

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
    pub(super) fn step(&mut self, call: Call, order: StepIs, this: &mut ThisCall) -> Result<String, Failed> {
        let left = self.left.take();
        let Some(target) = call.target() else {
            let done = self.done(call, this);
            this.same_page = done.is_ok().then_some(false);
            return done;
        };
        if !is_allowed(true) {
            return self.done(call, this);
        }
        let held_in = self.held_in(&target.element);
        let begun = match self.begin(&target, &call, left, this) {
            Ok(Some(begun)) => begun,
            Ok(None) => {
                this.unread = self.unread.clone();
                let done = self.done(call, this);
                this.same_page = done.is_ok().then_some(false);
                this.stopped = Some("unread");
                return done;
            }
            Err(why) => return self.told(Err(why), held_in, this),
        };
        if let (StepIs::Before(next), Call::TypeText { text, take: false, .. }) = (&order, &call) {
            let is_own = begun.element.lineage().is_some_and(|line| is_own_field(&line.above));
            let _ = self.foresee(next, &in_field(text, &begun.target.role, is_own), begun.target.n, &target.app, this);
        }
        let may_send = match &call {
            Call::PressEnterFinal { .. } => Some(true),
            Call::PressSamePlace { text, .. } => Some(text.is_some()),
            Call::PressFinal(_) => Some(false),
            _ => None,
        };
        let only_looks = matches!(call, Call::LookFinal { .. });
        let done = self.carry_out(call, this);
        let nothing_pressed = matches!(&done, Err(Failed { code: "second_look", .. }));
        if nothing_pressed || (only_looks && done.is_ok()) {
            this.same_page = done.is_ok().then_some(true);
            self.left = Some(Left { reading: begun.reading, nodes: begun.before });
            return self.told(done, held_in, this);
        }
        if let (Ok(Did::Acted(what, _)), StepIs::Any | StepIs::Before(_)) = (&done, &order) {
            match self.stays(&begun) {
                Ok(nodes) => {
                    this.same_page = Some(true);
                    self.left = Some(Left { reading: begun.reading, nodes });
                    return Ok(format!("{what}{}", std::mem::take(&mut this.replaced)));
                }
                Err(why) => {
                    this.stopped = Some(why);
                    this.unread = self.unread.clone();
                }
            }
        }
        this.same_page = done.is_ok().then_some(false);
        let acted = matches!(done, Ok(Did::Acted(..)));
        let field = may_send.filter(|_| acted).and_then(|by_enter| field_for(&begun.before, begun.target.n, by_enter));
        this.sent_from = field.map(|field| Sent { reading: begun.reading, field });
        this.before = Some(begun.before);
        self.told(done, held_in, this)
    }

    fn begin(&mut self, target: &Target, call: &Call, left: Option<Left>, this: &mut ThisCall) -> Result<Option<Begun>, Failed> {
        let (id, n) = element_id(&target.element).ok_or_else(changed)?;
        let (now, _) = self.see()?;
        let read_at = Instant::now();
        let seen = self.readings.iter().find(|r| r.id == id).ok_or_else(changed)?;
        if !now.sight.shows_the_same_page(&seen.sight) {
            return Err(changed());
        }
        let left = left.filter(|left| left.reading == id);
        if !(now.whole && seen.whole) {
            return if left.is_none() { Ok(None) } else { Err(changed()) };
        }
        let before = now.nodes.clone();
        let last = left.as_ref().map_or(&seen.nodes, |left| &left.nodes);
        if !may_begin(&seen.nodes, last, &before) {
            return Err(changed());
        }
        let target_now = seen.nodes.get(n).and_then(|node| same_part(&seen.nodes, node, &before)).ok_or_else(changed)?.clone();
        this.is_on_now = !target_now.marks.contains(&"disabled");
        if !this.is_on_now {
            return failed("turned_off", TURNED_OFF);
        }
        let held = self.held(target, this)?;
        if !now.sight.element(target_now.n).is_some_and(|e| e.is(held.element)) {
            return Err(changed());
        }
        let step = match call {
            Call::TypeText { .. } => Step::Typed,
            Call::Press(_) | Call::PressChecked(_) => held.element.lineage().map_or(Step::Leads, |line| step_of(&line.own, &line.above)),
            _ => Step::Leads,
        };
        this.just_read = Some((Shown { app: now.app, title: now.title, sight: now.sight, nodes: now.nodes }, read_at));
        Ok(Some(Begun { reading: id, target: target_now, value: held.element.text("AXValue"), element: held.element.clone(), step, before }))
    }

    fn stays(&mut self, begun: &Begun) -> Result<Vec<Node>, &'static str> {
        if begun.step == Step::Leads {
            return Err("leads");
        }
        let Pauses { between_looks, quiet_for } = pauses_after(&begun.step);
        let since = Instant::now();
        sleep(between_looks);
        let mut last = self.page_now(begun.reading)?;
        let mut quiet_since = Instant::now();
        while since.elapsed() < SETTLED_WITHIN {
            sleep(between_looks);
            let now = self.page_now(begun.reading)?;
            if differs(&last, &now) {
                quiet_since = Instant::now();
            }
            last = now;
            if quiet_since.elapsed() < quiet_for || (begun.step == Step::Set && begun.element.text("AXValue") == begun.value) {
                continue;
            }
            let seen = self.readings.iter().find(|r| r.id == begun.reading).ok_or("other_page")?;
            if goes_on(&begun.step, &begun.target, &seen.nodes, &begun.before, &last) {
                return Ok(last);
            }
            if differs(&begun.before, &last) {
                return Err("page_changed");
            }
        }
        Err("not_settled")
    }

    fn page_now(&mut self, reading: u64) -> Result<Vec<Node>, &'static str> {
        let (now, _) = self.see().map_err(|e| e.code)?;
        let seen = self.readings.iter().find(|r| r.id == reading).ok_or("other_page")?;
        if !now.sight.shows_the_same_page(&seen.sight) {
            return Err("other_page");
        }
        if now.whole && seen.whole { Ok(now.nodes) } else { Err("unread") }
    }
}
