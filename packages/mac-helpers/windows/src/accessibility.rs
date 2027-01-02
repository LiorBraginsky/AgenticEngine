use std::ffi::c_void;
use std::ptr::{null, NonNull};

use objc2_application_services::{AXCopyMultipleAttributeOptions, AXError, AXIsProcessTrustedWithOptions, AXUIElement, AXValue, AXValueType, kAXTrustedCheckOptionPrompt};
use objc2_core_foundation::{CFArray, CFBoolean, CFDictionary, CFNumber, CFRange, CFRetained, CFString, CFType, CFURL, CGPoint, CGRect, CGSize};

use crate::geometry::{is_blank, Rect};
use crate::window::{has_known_place, Holds, Kind};

const PATIENCE_S: f32 = 0.4;
const MAX_PARENTS: usize = 200;
const TRIES: usize = 2;

pub fn is_allowed(ask: bool) -> bool {
    unsafe {
        let options = CFDictionary::<CFString, CFBoolean>::from_slices(&[kAXTrustedCheckOptionPrompt], &[CFBoolean::new(ask)]);
        AXIsProcessTrustedWithOptions(Some(options.as_ref()))
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Performed {
    Done,
    Unsupported,
    Unsure,
}

pub struct Lineage {
    pub own: Kind,
    pub parents: Vec<Element>,
    pub above: Vec<Kind>,
}

impl Lineage {
    pub fn each(&self) -> impl Iterator<Item = (&Element, &Kind)> {
        self.parents.iter().zip(&self.above)
    }

    pub fn window(&self) -> Option<&Element> {
        self.each().filter(|(_, k)| k.role == "AXWindow").last().map(|(e, _)| e)
    }

    pub fn page(&self) -> Option<&Element> {
        self.each().filter(|(_, k)| k.role == "AXWebArea").last().map(|(e, _)| e)
    }
}

#[derive(Clone)]
pub struct Element(CFRetained<AXUIElement>);

pub struct Values(Vec<CFRetained<CFType>>);

impl Element {
    pub fn app(pid: i32) -> Self {
        let app = unsafe { AXUIElement::new_application(pid) };
        unsafe { app.set_messaging_timeout(PATIENCE_S) };
        Element(app)
    }

    pub fn whole_screen() -> Self {
        let screen = unsafe { AXUIElement::new_system_wide() };
        unsafe { screen.set_messaging_timeout(PATIENCE_S) };
        Element(screen)
    }

    pub fn belongs_to(&self, app: i32) -> bool {
        std::iter::successors(Some(self.clone()), Element::parent).take(MAX_PARENTS).any(|e| e.pid() == Some(app))
    }

    pub fn parents(&self) -> impl Iterator<Item = Element> {
        std::iter::successors(self.parent(), Element::parent).take(MAX_PARENTS)
    }

    pub fn lineage(&self) -> Option<Lineage> {
        (0..TRIES).find_map(|_| {
            let own = self.sure_kind()?;
            let parents: Vec<Element> = self.parents().collect();
            let above = parents.iter().map(Element::sure_kind).collect::<Option<Vec<Kind>>>()?;
            has_known_place(&own, &above).then_some(Lineage { own, parents, above })
        })
    }

    fn sure_kind(&self) -> Option<Kind> {
        let told = |attribute: &str| {
            let mut value: *const CFType = null();
            let err = unsafe { self.0.copy_attribute_value(&CFString::from_str(attribute), NonNull::from(&mut value)) };
            let text = owned(err, value).and_then(|v| as_text(&v)).unwrap_or_default();
            (![AXError::CannotComplete, AXError::InvalidUIElement].contains(&err)).then_some(text)
        };
        let role = Some(told("AXRole")?).filter(|r| !r.is_empty()).unwrap_or_else(|| "AXUnknown".into());
        Some(Kind { role, subrole: told("AXSubrole")? })
    }

    pub fn kind(&self) -> Kind {
        Kind { role: self.text("AXRole").unwrap_or_default(), subrole: self.text("AXSubrole").unwrap_or_default() }
    }

    fn parent(&self) -> Option<Element> {
        self.get("AXParent").and_then(as_element)
    }

    pub fn pid(&self) -> Option<i32> {
        let mut pid = 0;
        let err = unsafe { self.0.pid(NonNull::from(&mut pid)) };
        (err == AXError::Success).then_some(pid)
    }

    pub fn get(&self, attribute: &str) -> Option<CFRetained<CFType>> {
        let mut value: *const CFType = null();
        let err = unsafe { self.0.copy_attribute_value(&CFString::from_str(attribute), NonNull::from(&mut value)) };
        owned(err, value)
    }

    pub fn holds(&self, attribute: &str) -> Holds {
        let mut value: *const CFType = null();
        let err = unsafe { self.0.copy_attribute_value(&CFString::from_str(attribute), NonNull::from(&mut value)) };
        match (err, owned(err, value).and_then(|v| as_text(&v))) {
            (_, Some(text)) => if is_blank(&text) { Holds::Blank } else { Holds::Text },
            (AXError::InvalidUIElement, _) => Holds::Gone,
            (AXError::CannotComplete | AXError::Failure, _) => Holds::Silent,
            _ => Holds::Nothing,
        }
    }

    pub fn may_be_on(&self, attribute: &str) -> bool {
        self.get(attribute).map_or_else(|| self.holds(attribute) == Holds::Silent, |v| v.downcast_ref::<CFBoolean>().is_some_and(CFBoolean::as_bool))
    }

    pub fn blocks_its_app(&self) -> bool {
        self.kind().role == "AXSheet" || self.may_be_on("AXModal")
    }

    pub fn get_all(&self, attributes: &CFArray<CFString>) -> Option<Values> {
        let mut values: *const CFArray = null();
        let err = unsafe { self.0.copy_multiple_attribute_values(attributes.as_ref(), AXCopyMultipleAttributeOptions(0), NonNull::from(&mut values)) };
        let values = owned(err, values)?;
        let values: CFRetained<CFArray<CFType>> = unsafe { CFRetained::cast_unchecked(values) };
        Some(Values(values.to_vec()))
    }

    pub fn turn_on(&self, attribute: &str) -> bool {
        self.set(attribute, true)
    }

    pub fn set(&self, attribute: &str, on: bool) -> bool {
        self.write(attribute, on) == AXError::Success
    }

    pub fn has_answered_to(&self, attribute: &str) -> bool {
        !matches!(self.write(attribute, true), AXError::CannotComplete | AXError::Failure)
    }

    fn write(&self, attribute: &str, on: bool) -> AXError {
        let value: &CFType = CFBoolean::new(on).as_ref();
        unsafe { self.0.set_attribute_value(&CFString::from_str(attribute), value) }
    }

    pub fn can(&self, action: &str) -> bool {
        self.actions().1.is_some_and(|names| lists(&names, action))
    }

    pub fn may(&self, action: &str) -> bool {
        let (err, names) = self.actions();
        names.map_or(matches!(err, AXError::CannotComplete | AXError::Failure), |names| lists(&names, action))
    }

    fn actions(&self) -> (AXError, Option<CFRetained<CFArray>>) {
        let mut names: *const CFArray = null();
        let err = unsafe { self.0.copy_action_names(NonNull::from(&mut names)) };
        (err, owned(err, names))
    }

    pub fn has(&self, attribute: &str) -> bool {
        let mut names: *const CFArray = null();
        let err = unsafe { self.0.copy_attribute_names(NonNull::from(&mut names)) };
        owned(err, names).is_some_and(|names| lists(&names, attribute))
    }

    pub fn perform(&self, action: &str) -> Performed {
        match unsafe { self.0.perform_action(&CFString::from_str(action)) } {
            AXError::Success => Performed::Done,
            AXError::ActionUnsupported | AXError::NotImplemented => Performed::Unsupported,
            _ => Performed::Unsure,
        }
    }

    pub fn text(&self, attribute: &str) -> Option<String> {
        self.get(attribute).and_then(|v| as_text(&v))
    }

    pub fn address(&self) -> Option<String> {
        self.get("AXURL")?.downcast_ref::<CFURL>().map(|u| u.string().to_string())
    }

    pub fn at(&self, x: f64, y: f64) -> Option<Element> {
        let mut found: *const AXUIElement = null();
        let err = unsafe { self.0.copy_element_at_position(x as f32, y as f32, NonNull::from(&mut found)) };
        owned(err, found).map(Element)
    }

    pub fn is(&self, other: &Element) -> bool {
        self.0 == other.0
    }

    pub fn rect(&self) -> Option<Rect> {
        rect_of(as_point(&*self.get("AXPosition")?)?, as_size(&*self.get("AXSize")?)?)
    }

    pub fn visible_text(&self) -> Option<(usize, String)> {
        let range = as_range(&*self.get("AXVisibleCharacterRange")?)?;
        let text = self.ask("AXStringForRange", range)?;
        Some((usize::try_from(range.location).ok()?, as_text(&text)?))
    }

    pub fn rect_of_text(&self, start: usize, len: usize) -> Option<Rect> {
        let range = CFRange::new(isize::try_from(start).ok()?, isize::try_from(len).ok()?);
        let found = self.ask("AXBoundsForRange", range)?;
        let mut rect = CGRect::default();
        read(&found, AXValueType::CGRect, &mut rect).then_some(())?;
        rect_of(rect.origin, rect.size)
    }

    pub fn selected(&self) -> Option<(usize, usize)> {
        let range = as_range(&*self.get("AXSelectedTextRange")?)?;
        Some((usize::try_from(range.location).ok()?, usize::try_from(range.length).ok()?))
    }

    pub fn select(&self, start: usize, len: usize) -> bool {
        let (Ok(start), Ok(len)) = (isize::try_from(start), isize::try_from(len)) else { return false };
        let mut range = CFRange::new(start, len);
        let Some(value) = (unsafe { AXValue::new(AXValueType::CFRange, NonNull::from(&mut range).cast::<c_void>()) }) else { return false };
        unsafe { self.0.set_attribute_value(&CFString::from_str("AXSelectedTextRange"), value.as_ref()) == AXError::Success }
    }

    fn ask(&self, attribute: &str, mut range: CFRange) -> Option<CFRetained<CFType>> {
        let parameter = unsafe { AXValue::new(AXValueType::CFRange, NonNull::from(&mut range).cast::<c_void>()) }?;
        let mut value: *const CFType = null();
        let err = unsafe { self.0.copy_parameterized_attribute_value(&CFString::from_str(attribute), parameter.as_ref(), NonNull::from(&mut value)) };
        owned(err, value)
    }
}

impl Values {
    pub fn text(&self, at: usize) -> String {
        self.0.get(at).and_then(|v| as_text(v)).unwrap_or_default()
    }

    pub fn is_true(&self, at: usize) -> bool {
        self.0.get(at).and_then(|v| v.downcast_ref::<CFBoolean>()).is_some_and(CFBoolean::as_bool)
    }

    pub fn is_false(&self, at: usize) -> bool {
        self.0.get(at).and_then(|v| v.downcast_ref::<CFBoolean>()).is_some_and(|b| !b.as_bool())
    }

    pub fn rect(&self, position: usize, size: usize) -> Option<Rect> {
        rect_of(as_point(self.0.get(position)?)?, as_size(self.0.get(size)?)?)
    }

    pub fn count(&self, at: usize) -> Option<usize> {
        let value = self.0.get(at)?;
        if let Some(array) = value.downcast_ref::<CFArray>() {
            return Some(array.len());
        }
        let mut why = AXError::Success;
        (read(value, AXValueType::AXError, &mut why) && why == AXError::NoValue).then_some(0)
    }

    pub fn elements(&self, at: usize) -> Vec<Element> {
        self.0.get(at).map(|v| as_elements(v)).unwrap_or_default()
    }
}

fn lists(names: &CFArray, name: &str) -> bool {
    let names: &CFArray<CFString> = unsafe { &*std::ptr::from_ref(names).cast() };
    names.iter().any(|n| n.to_string() == name)
}

pub fn as_elements(value: &CFType) -> Vec<Element> {
    let Some(array) = value.downcast_ref::<CFArray>() else { return Vec::new() };
    let array: &CFArray<CFType> = unsafe { &*std::ptr::from_ref(array).cast() };
    array.iter().filter_map(|v| v.downcast::<AXUIElement>().ok()).map(Element).collect()
}

pub fn as_element(value: CFRetained<CFType>) -> Option<Element> {
    value.downcast::<AXUIElement>().ok().map(Element)
}

fn owned<T: objc2_core_foundation::Type>(err: AXError, value: *const T) -> Option<CFRetained<T>> {
    let value = NonNull::new(value.cast_mut()).map(|v| unsafe { CFRetained::from_raw(v) });
    if err == AXError::Success { value } else { None }
}

pub fn as_text(value: &CFType) -> Option<String> {
    if let Some(text) = value.downcast_ref::<CFString>() {
        return Some(text.to_string());
    }
    if let Some(flag) = value.downcast_ref::<CFBoolean>() {
        return Some(u8::from(flag.as_bool()).to_string());
    }
    let number = value.downcast_ref::<CFNumber>()?.as_f64()?;
    Some(((number * 100.0).round() / 100.0).to_string())
}

fn read<T>(value: &CFType, kind: AXValueType, into: &mut T) -> bool {
    value.downcast_ref::<AXValue>().is_some_and(|v| unsafe { v.r#type() == kind && v.value(kind, NonNull::from(into).cast::<c_void>()) })
}

fn as_point(value: &CFType) -> Option<CGPoint> {
    let mut point = CGPoint::default();
    read(value, AXValueType::CGPoint, &mut point).then_some(point)
}

fn as_size(value: &CFType) -> Option<CGSize> {
    let mut size = CGSize::default();
    read(value, AXValueType::CGSize, &mut size).then_some(size)
}

fn as_range(value: &CFType) -> Option<CFRange> {
    let mut range = CFRange::new(0, 0);
    read(value, AXValueType::CFRange, &mut range).then_some(range)
}

fn rect_of(at: CGPoint, size: CGSize) -> Option<Rect> {
    let rect = Rect { x: at.x, y: at.y, w: size.width, h: size.height };
    [rect.x, rect.y, rect.w, rect.h].iter().all(|v| v.is_finite()).then_some(rect)
}

pub fn names(attributes: &[&str]) -> CFRetained<CFArray<CFString>> {
    let names: Vec<CFRetained<CFString>> = attributes.iter().map(|a| CFString::from_str(a)).collect();
    CFArray::from_retained_objects(&names)
}
