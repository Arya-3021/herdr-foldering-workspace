// Session icons: the program's own icon from Herdr (icons/claude.svg, icons/codex.svg, ...),
// dimmed while the session is not working. No character art ships with this layout.
import {image, svg} from "gpui-kit";

export function sessionAvatar(pane, size = 20) {
  const provider = (pane.app || pane.program?.key || "").toLowerCase();
  const active = pane.status === "working", opacity = active ? 1 : 0.5;
  const program = pane.program;
  if (program?.icon) return (program.tint ? svg(program.icon).text_color("#c6d0dc") : image(program.icon)).size(size).flex_none().opacity(opacity).tooltip(program.name);
  if (provider.includes("codex")) return image("icons/codex.svg").size(size).flex_none().opacity(opacity).tooltip("Codex");
  if (provider.includes("claude")) return image("icons/claude.svg").size(size).flex_none().opacity(opacity).tooltip("Claude");
  return svg("mods/workspace-chrome/terminal.svg").size(size).flex_none().text_color("#c6d0dc").tooltip("터미널");
}
