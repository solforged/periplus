# The unpacked extension, in share/periplus, and `periplus-install DIRECTORY`, which puts it where a browser
# can load it from. Override `settings` to change the defaults in src/config.ts:
#   periplus.override { settings.scrollStep = 80; }
{
  lib,
  stdenvNoCC,
  bun,
  coreutils,
  jq,
  makeWrapper,
  writeText,
  settings ? { },
}:
stdenvNoCC.mkDerivation {
  pname = "periplus";
  inherit (lib.importJSON ./package.json) version;

  # The build uses Bun and these files only: the npm packages are for type checks and browser tests.
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [
      ./package.json
      ./scripts
      ./src
    ];
  };

  nativeBuildInputs = [
    bun
    jq
    makeWrapper
  ];

  buildPhase = ''
    runHook preBuild
    export HOME="$TMPDIR"
    bun scripts/build.ts --out dist --settings ${writeText "periplus-settings.json" (builtins.toJSON settings)}
    runHook postBuild
  '';

  doCheck = true;
  checkPhase = ''
    runHook preCheck
    bun test src scripts
    runHook postCheck
  '';

  installPhase = ''
    runHook preInstall
    mkdir -p "$out/share"
    cp -r dist "$out/share/periplus"
    install -Dm755 scripts/install.sh "$out/bin/periplus-install"
    wrapProgram "$out/bin/periplus-install" \
      --prefix PATH : ${
        lib.makeBinPath [
          coreutils
          jq
        ]
      } \
      --add-flags "$out/share/periplus"
    runHook postInstall
  '';

  meta = {
    description = "Small, fast keyboard navigation extension for Brave and Chromium";
    homepage = "https://github.com/solforged/periplus";
    license = lib.licenses.mit;
    mainProgram = "periplus-install";
    platforms = lib.platforms.all;
  };
}
