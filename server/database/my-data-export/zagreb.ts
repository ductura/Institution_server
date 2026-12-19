import { zagrebWall } from "../../domain/index.ts";

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * An instant of the package as a person in Zagreb reads it, `19. 12. 2026.
 * 09:15`; not an instant is an empty cell. The zone rule is the domain's
 * (no Intl, which follows the host).
 */
export function zagrebReadableMinute(instant: string): string {
  const epochMs = Date.parse(instant);
  if (Number.isNaN(epochMs)) return "";
  const at = zagrebWall(epochMs);
  return `${at.day}. ${at.month}. ${at.year}. ${pad(at.hour)}:${pad(at.minute)}`;
}
