use iced::widget::text::{LineHeight, Wrapping};
use iced::{
    Alignment, Length,
    widget::{center, row},
};

use crate::{Element, Text, theme::Theme};
use iced::Widget;

pub enum ButtonLabel<'a> {
    Icon(Text<'a>),
    Text(Text<'a>),
    IconWithText { icon: Text<'a>, text: Text<'a> },
}

impl<'a> ButtonLabel<'a> {
    pub fn into_button<Message: 'a>(
        self,
    ) -> iced::widget::Button<'a, Message, Element<'a, Message>, Theme> {
        match self {
            ButtonLabel::Icon(icon) => Self::button(icon.boxed()),
            ButtonLabel::Text(text) => Self::button(Self::text(text).boxed()).padding([0, 18]),
            ButtonLabel::IconWithText { icon, text } => Self::button(
                row![icon, Self::text(text)]
                    .align_y(Alignment::Center)
                    .spacing(8)
                    .boxed(),
            )
            .padding([0, 18]),
        }
    }

    fn text(label_text: Text<'a>) -> Text<'a> {
        label_text
            .wrapping(Wrapping::None)
            .line_height(LineHeight::Relative(1.5))
    }

    fn button<Message: 'a>(
        content: Element<'a, Message>,
    ) -> iced::widget::Button<'a, Message, Element<'a, Message>, Theme> {
        iced::widget::Button::new(center(content).boxed())
            .width(Length::Shrink)
            .height(36)
            .clip(true)
    }
}
