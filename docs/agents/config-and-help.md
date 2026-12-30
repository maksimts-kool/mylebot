# `/config` pages and `/help`

Tests: [`tests/config/`](../../tests/config/), [`tests/help/`](../../tests/help/).

## Contributing a settings page

- A feature contributes a page by returning a `ConfigSection` on `BotFeature.configSections`, reading and writing through its server port. [`src/bot.ts`](../../src/bot.ts) collects those and passes them to the configuration feature, so features stay independent of one another.
- A section renders itself and applies its own component interactions. The panel owns the command, the manager check, navigation, and the acknowledgement.
- Namespace every section component with `config:<sectionId>:`, and keep a section to four action rows so the panel's navigation row fits.

## Use the presets

Build every page from [`config-presets.ts`](../../src/shared/discord/config-presets.ts): `configPage`, the field-value helpers, and the button and select builders. They are what keep independently contributed pages looking like one panel: they derive the page title from the section's own emoji and label, apply the brand colour, enforce the four-row limit, and give every page the same wording for an unset setting and the same shape of on/off switch. When a page needs something new, extend the presets.

## Help

`/help` is built the same way from `BotFeature.help`, so it can never list a command the bot does not answer.
