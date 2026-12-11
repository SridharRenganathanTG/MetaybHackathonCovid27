// Who may read admin data: a request with the admin JWT as a Bearer header or in the mm_admin cookie.
import { verifyJwt } from "./auth";

export const ADMIN_COOKIE = "mm_admin";

export function isAdmin(req: Request) {
  const bearer = req.headers.get("authorization")?.replace(/^Bearer /, "");
  const cookie = req.headers
    .get("cookie")
    ?.split(/;\s*/)
    .find((c) => c.startsWith(`${ADMIN_COOKIE}=`))
    ?.slice(ADMIN_COOKIE.length + 1);
  return Boolean(verifyJwt(bearer) ?? verifyJwt(cookie));
}
