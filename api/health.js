export function GET() {
  return Response.json({ ok: true, service: 'pulsetrade-yahoo-proxy', runtime: 'vercel-function' });
}
