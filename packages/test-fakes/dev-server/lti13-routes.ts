// The LTI 1.3 tool on the dev fake server (LTI13-SRV). There is no platform
// here: the login and the launch go straight to the page /aplikacija/lti with
// an invented handle, the claim answers for the signed-in account (a teacher of
// a course claims as a teacher, anyone else as a student), and a teacher of the
// assignment links a resource link, answers Deep Linking, sends a score of a
// student of the course and reads an invented membership list. The real rules
// are app.lti_* (20261226260000) and server/external/lti13. Links live in
// memory beside the state.
import { requestKeyOf } from "./request-key.ts";
import type { Handlers } from "./server.ts";
import { teachesCourse, type Account, type State } from "./state.ts";

const PAGE = "/aplikacija/lti";
const HANDLE = "lazna-rucka-lti-000000000000000000000000001";
const LAUNCH_ID = "000000c1-0000-4000-8000-000000000001";
const LINKS = new WeakMap<object, Set<string>>();

function linksOf(state: object): Set<string> {
  const links = LINKS.get(state) ?? new Set<string>();
  LINKS.set(state, links);
  return links;
}

function teaches(state: State, account: Account | null, assignmentId: string): boolean {
  const assignment = state.assignments.find((a) => a.id === assignmentId.toLowerCase());
  const course = state.courses.find((c) => c.id === assignment?.courseId);
  return account !== null && course !== undefined && teachesCourse(course, account);
}

function isTeacher(state: State, account: Account): boolean {
  return state.courses.some((course) => teachesCourse(course, account));
}

const launched = {
  status: 303 as const,
  headers: {
    location: PAGE,
    "set-cookie": [
      `__Host-ductura-lti-launch=${HANDLE}; Path=/; Max-Age=600; Secure; HttpOnly; SameSite=Lax`,
    ],
  },
};

export const LTI13_HANDLERS: Handlers = {
  "lti.initiation.get": () => launched,
  "lti.initiation.post": () => launched,
  "lti.launch.post": () => launched,
  "lti.jwks.get": () => ({
    status: 200,
    body: {
      keys: [
        {
          kty: "RSA",
          n: "lazni-modul-kljuca",
          e: "AQAB",
          kid: "lazni-kljuc",
          alg: "RS256",
          use: "sig",
        },
      ],
    },
  }),
  // The fake keeps no handle: any signed-in account claims the one invented launch.
  "lti.launch-claim.post": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    const teacher = isTeacher(state, account);
    const course = state.courses.find((c) => teachesCourse(c, account));
    const assignment = state.assignments.find((a) => a.courseId === course?.id);
    return {
      status: 200,
      body: {
        launchId: LAUNCH_ID,
        messageType: "resource_link",
        ltiRole: teacher ? "teacher" : "student",
        contextTitle: "Lažni kolegij platforme",
        assignmentId: null,
        suggestedAssignmentId: teacher && assignment !== undefined ? assignment.id : null,
      },
    };
  },
  "lti.resource-link.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (params.launchId !== LAUNCH_ID || !teaches(state, account, body.assignmentId)) {
      return { error: "not_found" };
    }
    linksOf(state).add(body.assignmentId);
    return { status: 200, body: { assignmentId: body.assignmentId, scores: true, members: true } };
  },
  "lti.deep-link.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (params.launchId !== LAUNCH_ID || !teaches(state, account, body.assignmentId)) {
      return { error: "not_found" };
    }
    return {
      status: 200,
      body: {
        returnUrl: "https://lms.example.invalid/deep/return",
        jwt: "lazni.potpisani.odgovor",
      },
    };
  },
  "lti.scores.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (body.scoreGiven > body.scoreMaximum) return { error: "invalid_input" };
    const assignment = state.assignments.find((a) => a.id === params.assignmentId);
    const course = state.courses.find((c) => c.id === assignment?.courseId);
    if (
      assignment === undefined ||
      !teaches(state, account, assignment.id) ||
      !linksOf(state).has(assignment.id) ||
      !course?.studentIds.includes(body.studentId)
    ) {
      return { error: "not_found" };
    }
    const key = requestKeyOf(state, account.id, "lti.scores.post", body.requestKey, [
      assignment.id,
      body.studentId,
      body.scoreGiven,
      body.scoreMaximum,
      body.comment ?? null,
    ]);
    if (key.use === "other") return { error: "conflict" };
    if (key.use === "new") key.remember();
    return { status: 200, body: { sent: 1 } };
  },
  "lti.members.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = state.assignments.find((a) => a.id === params.assignmentId);
    const course = state.courses.find((c) => c.id === assignment?.courseId);
    if (assignment === undefined || !teaches(state, account, assignment.id)) {
      return { error: "not_found" };
    }
    if (!linksOf(state).has(assignment.id)) return { error: "not_found" };
    return {
      status: 200,
      body: {
        members: [
          ...(course?.studentIds ?? []).map((studentId) => ({
            name: null,
            ltiRole: "student" as const,
            status: "Active" as const,
            studentId,
          })),
          {
            name: "Lažna Nastavnica",
            ltiRole: "teacher" as const,
            status: "Active" as const,
            studentId: null,
          },
        ],
      },
    };
  },
};
