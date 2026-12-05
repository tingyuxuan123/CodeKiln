/**
 * Describe how production UI edits, visual redesign exploration, and `.vetd` canvas
 * implementation connect when the built-in Vetta design capability is active.
 */
export function designWorkflowRouting(active: ReadonlySet<string>): string | undefined {
  if (!active.has('vetd_create')) return undefined;
  const askChannel = active.has('ask_user')
    ? 'briefly offer a two-option choice via ask_user'
    : 'briefly ask the user to choose';
  return [
    'UI design & frontend page changes (Vetta design is enabled in this workspace):',
    '- Routine or targeted page edits and UI polish in the repository: edit the production code directly and consult the `vetta-ui-craft` skill (which adapts Vetta spacing, typography, color, and anti-AI-tell standards to real codebases). Do not spin up a `.vetd` canvas for minor edits.',
    `- Major whole-page visual redesigns or visually important new screens where the visual direction is still open (and the user did not explicitly say to edit code directly or select \`vetta-ui-design\`): ${askChannel} between (1) exploring 2–3 visual directions on the Vetta design canvas first before coding, or (2) implementing directly in production code with \`vetta-ui-craft\`.`,
    '- Explicit `vetta-ui-design` selection or canvas-draft requests: create/edit a `.vetd` document with `vetd_*` tools, treating existing source files as read-only reference.',
    '- Implementing from an existing `.vetd` design into the repository: read its `theme.css`, `DESIGN.md` (if present), and target `frames/*.tsx` / `components/*`, then translate the design faithfully into the repository’s own framework, design tokens, components, and icon set (never leaking `.vetd`-only syntax such as `export const frame`).',
  ].join('\n');
}
