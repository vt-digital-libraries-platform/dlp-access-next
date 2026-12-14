// Load balancer health check. Answers without calling AppSync or any other
// backend, so the container is judged healthy on its own.
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ status: "ok" });
}
