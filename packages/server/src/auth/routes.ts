import { AppError, countFunnel, countSignIn, isAutomatedClient, upsertGithubUser, type SignInFail } from "@muster-town/core";
import { GithubDeviceInput, type AuthConfig } from "@muster-town/schema";
import type { FastifyInstance } from "fastify";
import { parse, WEB_BASE } from "../context.ts";
import type { AuthSettings } from "./config.ts";
import { authorizeUrl, exchangeCode, fetchGithubUser } from "./github.ts";
import { checkState, clearSessionCookie, clearStateCookie, hasStateCookie, newState, safeReturnTo, sessionAuth, sessionCookie } from "./session.ts";

/**
 * Sign-in routes. One sign-in for the whole host (docs/hosted-collectives.md step 2): a hosted collective's
 * `/<slug>/auth/github` hands off to the root's flow with `?return_to=/<slug>/`, and the callback lands there.
 * `GET /api/auth/config`; web: `GET /auth/github` → GitHub → `GET /auth/github/callback` (sets the
 * session cookie) and `POST /auth/logout`; CLI device flow: `POST /api/auth/github/device { accessToken }` → town token.
 */
export function authRoutes(settings: AuthSettings) {
  return async function (app: FastifyInstance) {
    const world = app.world;
    const s = settings;
    const configured = () => {
      if (!s.githubClientId) throw new AppError("not_found", "GitHub login is not configured on this server (set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET).");
    };

    app.get("/api/auth/config", async (req): Promise<AuthConfig> => ({ githubClientId: s.githubClientId, publicUrl: s.publicUrl, dev: app.dev, session: !!sessionAuth(world, s, req) }));

    // a return-to names a hosted collective of this hub (or the Workshop's own client): never another host
    const returnTo = (raw: unknown) => safeReturnTo(raw, (slug) => `/${slug}/` === WEB_BASE || app.hub?.get(slug)?.state === "active");

    app.get("/auth/github", async (req, reply) => {
      configured();
      // the join funnel's `signInStarted` (gr_zoo2cf2zpp): Sign in pressed by a browser with no session, counted in the collective it came from
      // (a hosted one counts here and hands off; the root counts only its own, not a hand-off); scripts and headless checks never count
      const back = returnTo((req.query as { return_to?: unknown }).return_to);
      const slug = back ? /^\/([a-z0-9-]+)\//.exec(back)?.[1] : undefined;
      const handOff = !!slug && `/${slug}/` !== WEB_BASE;
      if (!isAutomatedClient(req.headers["user-agent"]) && !sessionAuth(world, s, req) && (s.hosted || !handOff)) {
        countFunnel(world, "signInStarted");
        console.log(`[auth] Sign in pressed${s.hosted ? ` in /${s.hosted.slug}/, handed to the root` : `, back to ${back ?? WEB_BASE}`}`);
      }
      if (s.hosted) return reply.redirect(`/auth/github?return_to=${encodeURIComponent(`/${s.hosted.slug}/`)}`);
      const { state, setCookie } = newState(s, back);
      return reply.header("set-cookie", setCookie).redirect(authorizeUrl(s, state));
    });

    app.get("/auth/github/callback", async (req, reply) => {
      configured();
      if (s.hosted) throw new AppError("not_found", "Sign-in comes back to the root: /auth/github/callback.");
      const q = req.query as { code?: string; state?: string; error?: string; error_description?: string };
      const checked = checkState(s, req, q.state);
      const back = (checked && checked.returnTo && returnTo(checked.returnTo)) || WEB_BASE;
      // the join funnel's `signInDone` / `signInFailed` (gr_ns65hva100): how each Sign in ended, a failure with its kind;
      // scripts never count. One log line per callback (no login, no IP) so the server logs can say what a day's presses were.
      const human = !isAutomatedClient(req.headers["user-agent"]);
      const ended = (outcome: "done" | SignInFail, detail = "") => {
        if (human) countSignIn(world, outcome);
        console.log(`[auth] sign-in ${outcome === "done" ? "done" : `failed: ${outcome}`}${detail ? ` (${detail.slice(0, 120)})` : ""}, back to ${back}${human ? "" : ", automated client"}`);
      };
      const fail = (kind: SignInFail, msg: string) => {
        ended(kind, kind === "state" ? (!q.code ? "no code" : hasStateCookie(s, req) ? "state cookie stale or not this press" : "no state cookie") : msg);
        return reply.header("set-cookie", clearStateCookie(s)).redirect(`${back.split(/[?#]/)[0]}?auth_error=${encodeURIComponent(msg)}`);
      };
      if (q.error) return fail(q.error === "access_denied" ? "denied" : "github", q.error_description ?? q.error);
      if (!q.code || !checked) return fail("state", "Sign-in expired or was started elsewhere. Try again.");
      let user, gh;
      try {
        gh = await fetchGithubUser(s, await exchangeCode(s, q.code));
        user = upsertGithubUser(world, gh, { admins: s.admins }).user;
      } catch (e) {
        return fail("exchange", (e as Error).message);
      }
      world.ops.ensureAvatar(user.id);
      ended("done");
      return reply.header("set-cookie", [clearStateCookie(s), sessionCookie(s, user.id, Date.now(), gh)]).redirect(back);
    });

    app.post("/auth/logout", async (_req, reply) => reply.header("set-cookie", clearSessionCookie(s)).send({ ok: true }));

    app.post("/api/auth/github/device", async (req) => {
      configured();
      const { accessToken } = parse(GithubDeviceInput, req.body);
      const gh = await fetchGithubUser(s, accessToken);
      const { user } = upsertGithubUser(world, gh, { admins: s.admins });
      world.ops.ensureAvatar(user.id);
      return { token: world.tokens.create("user", user.id), user };
    });
  };
}
