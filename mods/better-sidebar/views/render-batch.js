export function renderBatch(read) {
  let batch;
  return (view) => {
    if (!batch || batch.readers.has(view)) {
      const current = { value: read(), readers: new Set() };
      batch = current;
      Promise.resolve().then(() => {
        if (batch === current) batch = undefined;
      });
    }
    batch.readers.add(view);
    return batch.value;
  };
}
