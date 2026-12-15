#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app;
mod button;
mod dialog;
mod font;
mod icon;
mod settings;
mod theme;
mod util;

use crate::app::{App, Message};
use crate::theme::Theme;

type Element<'a, Message> = iced::Element<'a, Message, Theme, iced::Renderer>;
type Text<'a> = iced::widget::Text<'a, Theme>;

fn main() -> iced::Result {
    iced::application::<App, Message, Theme, iced::Renderer>(App::default, App::update, App::view)
        .title("Porthole")
        .theme(App::theme)
        .window(App::window_settings())
        .settings(App::settings())
        .subscription(App::subscription)
        .run()
}
