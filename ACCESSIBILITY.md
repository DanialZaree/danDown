# Accessibility Statement

**danDown** aims to be usable and accessible for everyone across Windows, macOS, and Linux, as well as in the Chrome and Firefox browser extensions.

## Accessibility Commitment

- **Keyboard navigation:** Interactive controls, dialogs, context menus, and tabs are built using accessible Radix UI primitives (`shadcn/ui`) with visible focus indicators and keyboard shortcuts.
- **Screen reader semantics:** Controls include ARIA roles, labels, and live status indicators (progress bars, dialog titles/descriptions, and form labels).
- **Color & contrast:** Both dark and light themes follow high-contrast foreground/background pairings, and download status is never communicated by color alone (text labels and icons accompany every state).
- **Responsive sizing:** Resizable desktop windows (`min 760×500`) and scalable text adapt cleanly across HiDPI displays.

## Known Limitations

- The live speed telemetry graph is primarily visual; numeric speed, peak throughput, percentage, and ETA values are always rendered as readable text alongside the chart.

## Reporting Accessibility Barriers

If you encounter any accessibility issue in the desktop app, browser extension, or documentation, please open an issue at [GitHub Issues](https://github.com/DanialZaree/downdan/issues/new/choose) and describe your OS, assistive technology (if any), and steps to reproduce.
