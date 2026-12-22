import { randomUUID } from "node:crypto";

import { Lti13Error } from "./errors.ts";
import { signRs256, type ToolSigner } from "./jws.ts";
import type { VerifiedLaunch } from "./launch.ts";

const DL = "https://purl.imsglobal.org/spec/lti-dl/claim/";
const LTI = "https://purl.imsglobal.org/spec/lti/claim/";

export type DeepLinkItem = {
  title: string;
  url: string;
  /** Asks the platform to make a grade book column for the link (AGS line item). */
  lineItem?: { scoreMaximum: number; label: string };
};

/**
 * The signed `LtiDeepLinkingResponse` that the browser posts to the platform's
 * return URL (form field `JWT`). Every item is an `ltiResourceLink` whose URL
 * must be on the tool's origin. The platform asked for these types, so a
 * request that does not accept `ltiResourceLink` gets no response.
 */
export async function buildDeepLinkingResponse(input: {
  launch: Pick<
    VerifiedLaunch,
    "messageType" | "issuer" | "clientId" | "deploymentId" | "deepLinking"
  >;
  items: readonly DeepLinkItem[];
  signer: ToolSigner;
  toolOrigin: string;
  nowSeconds: number;
}): Promise<{ returnUrl: string; jwt: string }> {
  const { launch } = input;
  if (launch.messageType !== "LtiDeepLinkingRequest" || !launch.deepLinking)
    throw new Lti13Error("message_type");
  if (!launch.deepLinking.acceptTypes.includes("ltiResourceLink")) throw new Lti13Error("scope");
  for (const item of input.items) {
    let url: URL;
    try {
      url = new URL(item.url);
    } catch {
      throw new Lti13Error("endpoint");
    }
    if (url.origin !== input.toolOrigin || url.username !== "" || url.hash !== "")
      throw new Lti13Error("endpoint");
  }
  const jwt = await signRs256(
    {
      iss: launch.clientId,
      aud: launch.issuer,
      iat: input.nowSeconds,
      exp: input.nowSeconds + 300,
      nonce: randomUUID(),
      [`${LTI}message_type`]: "LtiDeepLinkingResponse",
      [`${LTI}version`]: "1.3.0",
      [`${LTI}deployment_id`]: launch.deploymentId,
      [`${DL}content_items`]: input.items.map((item) => ({
        type: "ltiResourceLink",
        title: item.title,
        url: item.url,
        ...(item.lineItem === undefined ? {} : { lineItem: item.lineItem }),
      })),
      ...(launch.deepLinking.data === null ? {} : { [`${DL}data`]: launch.deepLinking.data }),
    },
    input.signer,
  );
  return { returnUrl: launch.deepLinking.returnUrl, jwt };
}
