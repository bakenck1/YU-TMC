const fetchUpstream = globalThis.fetch;
const publishedRooms = new Map([
  ["YUQ1:00000000000000000000000000", "browser-smoke-qr-office"],
  ["YUQ1:00000000000000000000000001", "tmc_10000000-0000-4000-8000-000000000010"],
  ["tmc_10000000-0000-4000-8000-000000000005", "browser-smoke-imported-office"],
  ["tmc_10000000-0000-4000-8000-000000000010", "tmc_10000000-0000-4000-8000-000000000010"],
]);

globalThis.fetch = (input, options) => {
  const address = input instanceof Request ? input.url : String(input);
  if (address.startsWith("https://qabyldau.yu.edu.kz/")) {
    const url = new URL(address);
    if (url.pathname === "/api/yu" && url.searchParams.get("view") === "resolve") {
      const value = url.searchParams.get("value");
      const printedCode = value?.match(/\/rooms\/qr\/([^/?#]+)$/)?.[1];
      const id = publishedRooms.get(printedCode ? decodeURIComponent(printedCode) : value);
      return Promise.resolve(id
        ? Response.json({ id, enabled: 1 })
        : Response.json({ error: "ROOM" }, { status: 404 }));
    }
  }
  return fetchUpstream(input, options);
};
