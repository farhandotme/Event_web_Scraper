export async function api(path, body) {
  const res = await fetch(
    `/api${path}`,
    body === undefined
      ? { credentials: "same-origin" }
      : {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok)
    throw Object.assign(new Error(data.error || "Something went wrong"), {
      status: res.status,
    });
  return data;
}
