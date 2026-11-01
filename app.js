import("tsx/esm/api")
  .then(({ tsImport }) => tsImport("./src/server.ts", import.meta.url))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
