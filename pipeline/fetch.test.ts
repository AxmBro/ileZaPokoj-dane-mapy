import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { sha256 } from "./common.ts";
import { download } from "./fetch.ts";

async function serve(t: TestContext, handler: http.RequestListener) {
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fetch-test-"));
  t.after(() => {
    server.closeAllConnections();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, target: path.join(dir, "file.zip") };
}
const oldFile = Buffer.alloc(300_000, "a");
const newFile = Buffer.alloc(200_000, "b");

test("zerwane pobieranie wznawia od miejsca przerwania", async (t) => {
  const ranges: (string | undefined)[] = [];
  const { url, target } = await serve(t, (request, response) => {
    ranges.push(request.headers.range);
    const from = Number(request.headers.range?.match(/\d+/)?.[0] ?? 0);
    response.writeHead(from ? 206 : 200, { etag: '"1"', "content-length": oldFile.length - from });
    if (from) response.end(oldFile.subarray(from));
    else response.write(oldFile.subarray(0, 100_000), () => setTimeout(() => response.destroy(), 50));
  });
  const meta = await download(url, target, 1);
  assert.equal(meta.sha256, sha256(oldFile));
  assert.equal(meta.size, oldFile.length);
  assert.equal(ranges[0], undefined);
  assert.match(ranges[1]!, /^bytes=[1-9]\d*-$/);
  assert.deepEqual(fs.readdirSync(path.dirname(target)), ["file.zip"]);
});

test("plik podmieniony na serwerze w trakcie pobiera się od nowa, bez sklejki", async (t) => {
  let calls = 0;
  const { url, target } = await serve(t, (request, response) => {
    calls += 1;
    if (calls === 1) {
      response.writeHead(200, { etag: '"1"', "content-length": oldFile.length });
      response.write(oldFile.subarray(0, 100_000), () => setTimeout(() => response.destroy(), 50));
      return;
    }
    assert.equal(request.headers["if-range"], '"1"');
    response.writeHead(200, { etag: '"2"', "content-length": newFile.length });
    response.end(newFile);
  });
  assert.equal((await download(url, target, 1)).sha256, sha256(newFile));
});

test("pełny kawałek z przerwanego przebiegu (HTTP 416) nie blokuje pobrania", async (t) => {
  const { url, target } = await serve(t, (request, response) => {
    if (request.headers.range) {
      response.writeHead(416).end();
      return;
    }
    response.writeHead(200, { etag: '"1"', "content-length": newFile.length }).end(newFile);
  });
  fs.writeFileSync(`${target}.part`, newFile);
  fs.writeFileSync(`${target}.part.etag`, '"1"');
  assert.equal((await download(url, target, 1)).sha256, sha256(newFile));
});

test("przekierowanie prowadzi do pliku", async (t) => {
  const { url, target } = await serve(t, (request, response) => {
    if (request.url === "/") response.writeHead(302, { location: "/nowy" }).end();
    else response.writeHead(200, { "content-length": newFile.length }).end(newFile);
  });
  assert.equal((await download(url, target, 1)).sha256, sha256(newFile));
});

test("błąd serwera ponawia próbę", async (t) => {
  let calls = 0;
  const { url, target } = await serve(t, (_request, response) => {
    calls += 1;
    response.writeHead(calls === 1 ? 503 : 200, { "content-length": calls === 1 ? 0 : newFile.length });
    response.end(calls === 1 ? undefined : newFile);
  });
  assert.equal((await download(url, target, 1)).size, newFile.length);
  assert.equal(calls, 2);
});
