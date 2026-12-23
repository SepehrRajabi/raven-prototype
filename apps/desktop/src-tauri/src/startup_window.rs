//! The window that says why Raven could not start, on Linux. Plain GTK: it has to open when
//! the web view cannot. Shared with `startup-window/`, so it uses nothing else of Raven's.

use gtk::prelude::*;

/// What stopped Raven, in the words the person reads. Empty parts are left out.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Problem {
    pub title: String,
    /// What happened and why.
    pub cause: String,
    /// What the person can do.
    pub fix: String,
    /// A command that fixes it, to copy.
    pub command: String,
    /// What the system itself said, word for word.
    pub detail: String,
    /// Drawing without the graphics card may help.
    pub offer_software_drawing: bool,
    /// Raven is still trying, so waiting is an answer.
    pub still_trying: bool,
}

impl Problem {
    /// Everything in it as text, for the terminal, the log and "Copy details".
    pub fn as_text(&self) -> String {
        [&self.title, &self.cause, &self.fix, &self.command, &self.detail]
            .into_iter()
            .map(|part| part.trim())
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join("\n")
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[allow(dead_code)] // The helper program only tells Retry from the rest.
pub enum Choice {
    Retry,
    SoftwareDrawing,
    Wait,
    Close,
}

const RETRY: u16 = 1;
const SOFTWARE_DRAWING: u16 = 2;
const WAIT: u16 = 3;
const COPY: u16 = 4;

/// Opens the window and calls `chosen` once. GTK must be initialised, on this thread.
pub fn open(problem: Problem, chosen: impl FnOnce(Choice) + 'static) -> gtk::Dialog {
    let dialog = gtk::Dialog::new();
    dialog.set_title("Raven");
    dialog.set_default_size(520, -1);
    dialog.set_position(gtk::WindowPosition::Center);
    dialog.set_icon_name(Some("Raven"));

    let content = dialog.content_area();
    content.set_spacing(12);
    content.set_border_width(20);

    let title = label(&problem.title);
    let attributes = gtk::pango::AttrList::new();
    attributes.insert(gtk::pango::AttrInt::new_weight(gtk::pango::Weight::Semibold));
    attributes.insert(gtk::pango::AttrFloat::new_scale(1.2));
    title.set_attributes(Some(&attributes));
    content.add(&title);
    for text in [&problem.cause, &problem.fix] {
        if !text.is_empty() {
            content.add(&label(text));
        }
    }
    if !problem.command.is_empty() {
        let row = gtk::Box::new(gtk::Orientation::Horizontal, 8);
        let command = gtk::Entry::new();
        command.set_text(&problem.command);
        command.set_editable(false);
        let copy = gtk::Button::with_label("Copy");
        let text = problem.command.clone();
        copy.connect_clicked(move |button| {
            copy_text(&text);
            button.set_label("Copied");
        });
        row.pack_start(&command, true, true, 0);
        row.pack_start(&copy, false, false, 0);
        content.add(&row);
    }
    if !problem.detail.trim().is_empty() {
        content.add(&label("What the system said:"));
        let text = gtk::TextView::new();
        text.set_editable(false);
        text.set_monospace(true);
        text.set_wrap_mode(gtk::WrapMode::WordChar);
        if let Some(buffer) = text.buffer() {
            buffer.set_text(problem.detail.trim());
        }
        let scroll = gtk::ScrolledWindow::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
        scroll.set_shadow_type(gtk::ShadowType::In);
        scroll.set_min_content_height(90);
        scroll.add(&text);
        content.pack_start(&scroll, true, true, 0);
    }

    let response = gtk::ResponseType::Other;
    dialog.add_button("Copy details", response(COPY));
    dialog.add_button("Close Raven", gtk::ResponseType::Close);
    if problem.still_trying {
        dialog.add_button("Keep waiting", response(WAIT));
    }
    if problem.offer_software_drawing {
        dialog.add_button("Start with software drawing", response(SOFTWARE_DRAWING));
    }
    dialog.add_button("Try again", response(RETRY));
    dialog.set_default_response(response(RETRY));

    let mut chosen = Some(chosen);
    let chosen = std::cell::RefCell::new(move |choice| {
        if let Some(chosen) = chosen.take() {
            chosen(choice);
        }
    });
    let still_trying = problem.still_trying;
    dialog.connect_response(move |dialog, response| {
        let choice = match response {
            gtk::ResponseType::Other(COPY) => return copy_text(&problem.as_text()),
            gtk::ResponseType::Other(RETRY) => Choice::Retry,
            gtk::ResponseType::Other(SOFTWARE_DRAWING) => Choice::SoftwareDrawing,
            gtk::ResponseType::Other(WAIT) => Choice::Wait,
            // Closing the window with its own button must not end a Raven that may still open.
            gtk::ResponseType::DeleteEvent if still_trying => Choice::Wait,
            _ => Choice::Close,
        };
        dialog.hide();
        (chosen.borrow_mut())(choice);
    });
    if let Some(button) = dialog.widget_for_response(response(RETRY)) {
        button.grab_focus();
    }
    dialog.show_all();
    dialog.present();
    dialog
}

/// Opens the window and waits for an answer; `None` when no window can be opened. For use
/// before anything else runs GTK's loop.
pub fn ask(problem: Problem) -> Option<Choice> {
    gtk::init().ok()?;
    let answer = std::rc::Rc::new(std::cell::Cell::new(Choice::Close));
    let chosen = std::rc::Rc::clone(&answer);
    let _dialog = open(problem, move |choice| {
        chosen.set(choice);
        gtk::main_quit();
    });
    gtk::main();
    Some(answer.get())
}

fn label(text: &str) -> gtk::Label {
    let label = gtk::Label::new(Some(text));
    label.set_line_wrap(true);
    label.set_selectable(true);
    label.set_can_focus(false);
    label.set_max_width_chars(64);
    label.set_xalign(0.0);
    label
}

fn copy_text(text: &str) {
    let clipboard = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
    clipboard.set_text(text);
    // Hands the text to the clipboard manager, so it outlives this window.
    clipboard.store();
}
