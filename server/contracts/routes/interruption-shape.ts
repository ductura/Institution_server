// R-143: what the client says interrupted the recording before a commit marked
// `stepsNotReceived`; the same shape in the commit, the replay and the summary.
import { Type } from "@sinclair/typebox";

export const ClientInterruption = (description: string) =>
  Type.Object(
    {
      cause: Type.Union([Type.Literal("offline"), Type.Literal("unclean_close")]),
      statedBy: Type.Literal("client"),
    },
    { additionalProperties: false, description },
  );

/** The description of the field where it is read. */
export const INTERRUPTION_READ =
  "What the client said interrupted the recording before this commit: it was offline, or the " +
  "page was closed uncleanly. The client's statement, not proof; absent means the cause is " +
  "unknown. It names nothing of the device.";
