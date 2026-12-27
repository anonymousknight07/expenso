// Tells the browser which country it is in, from the header Vercel adds to
// every request. Only the two-letter code leaves this function: the visitor's
// address is never read or stored here.
export default function handler(req, res) {
  const code = req.headers["x-vercel-ip-country"];
  // Never cache: the next visitor through the same cache may be elsewhere.
  res.setHeader("Cache-Control", "private, no-store");
  return res.status(200).json({ country: /^[A-Z]{2}$/.test(code ?? "") ? code : null });
}
