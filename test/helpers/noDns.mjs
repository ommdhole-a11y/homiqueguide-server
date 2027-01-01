// Loaded before the tests (see package.json), so they give the same result
// with or without internet. Every domain has a mail server, except made-up
// ones (bad, invalid, nope, .test), which do not exist.
import dns from "node:dns";

dns.promises.resolveMx = async (host) => {
  if (/bad|invalid|nope|\.test$/.test(host)) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
  return [{ exchange: `mx.${host}`, priority: 1 }];
};
