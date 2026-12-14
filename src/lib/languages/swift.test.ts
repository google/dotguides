import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { existsSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { SwiftLanguageAdapter } from "./swift.js";

const DUMMY1_PBXPROJ_PATH = join(
  process.cwd(),
  "testing",
  "swift",
  "Dummy1",
  "Dummy1.xcodeproj",
  "project.pbxproj",
);

async function createXcodeProject(
  workspaceDir: string,
  options: {
    projectName?: string;
    repositoryUrl?: string;
    fallbackProductName?: string;
  },
): Promise<void> {
  const projectName = options.projectName ?? "App";
  const xcodeprojDir = join(workspaceDir, `${projectName}.xcodeproj`);
  await mkdir(xcodeprojDir, { recursive: true });

  let pbxproj = await readFile(DUMMY1_PBXPROJ_PATH, "utf-8");
  if (options.repositoryUrl !== undefined) {
    pbxproj = pbxproj.replace(
      'repositoryURL = "https://github.com/apple/swift-algorithms.git";',
      `repositoryURL = "${options.repositoryUrl}";`,
    );
  }
  if (options.fallbackProductName !== undefined) {
    pbxproj = pbxproj.replace(
      '88412CBE2EBDFD3300725E6C /* dummy-package */ = {\n\t\t\tisa = XCSwiftPackageProductDependency;\n\t\t\tproductName = "dummy-package";\n\t\t};',
      `88412CBE2EBDFD3300725E6C /* fallback-pkg */ = {\n\t\t\tisa = XCSwiftPackageProductDependency;\n\t\t\tproductName = "${options.fallbackProductName}";\n\t\t};`,
    );
  }

  await writeFile(join(xcodeprojDir, "project.pbxproj"), pbxproj, "utf-8");
}

describe("Swift Language Adapter", () => {
  let swift: SwiftLanguageAdapter;
  const tempDirs: string[] = [];

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "dotguides-swift-test-"));
    tempDirs.push(dir);
    return dir;
  }

  beforeEach(() => {
    const derivedDataPath = join(process.cwd(), "testing", "swift", "DerivedData");
    swift = new SwiftLanguageAdapter(derivedDataPath);
  });

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("should detect a Swift package", async () => {
    const testDir = join(process.cwd(), "testing", "swift", "dummy-package");
    const context = await swift.discover(testDir);

    expect(context.detected).toBe(true);
    expect(context.name).toBe("swift");
    expect(context.workspacePackage).toBeDefined();
    expect(context.workspacePackage!.name).toBe("dummy-package");
  });

  it("should detect an Xcode project", async () => {
    const testDir = join(process.cwd(), "testing", "swift", "Dummy1");
    const context = await swift.discover(testDir);

    expect(context.detected).toBe(true);
    expect(context.name).toBe("swift");
    expect(context.packages).toHaveLength(4);

    const samplePackage = context.packages.find((p) => p.name === "sample-swift-package");
    expect(samplePackage).toBeDefined();
    expect(samplePackage?.dir).toBe(
      join(process.cwd(), "testing", "swift", "DerivedData", "sample-swift-package"),
    );
    expect(samplePackage?.guides).toBe(true);

    const algorithmsPackage = context.packages.find((p) => p.name === "swift-algorithms");
    expect(algorithmsPackage).toBeDefined();
    expect(algorithmsPackage?.dir).toBe("unknown");
  });

  it("should correctly identify a local package", async () => {
    const testDir = join(process.cwd(), "testing", "swift", "Dummy1");
    const context = await swift.discover(testDir);

    const localPackage = context.packages.find((p) => p.name === "dummy-package");
    expect(localPackage).toBeDefined();
    const expectedPath = join(process.cwd(), "testing", "swift", "dummy-package");
    expect(localPackage?.dir).toBe(expectedPath);
  });

  describe("DerivedData package resolution", () => {
    const tests = [
      {
        desc: "resolves a package inside project-specific SourcePackages/checkouts",
        input: {
          projectName: "App",
          dirs: ["App-abcdef0123/SourcePackages/checkouts/swift-algorithms/.guides"],
          files: ["App-000000"],
        },
        expect: {
          pkgName: "swift-algorithms",
          relDir: "App-abcdef0123/SourcePackages/checkouts/swift-algorithms",
          guides: true,
        },
      },
      {
        desc: "resolves a package directly under DerivedData when no project directory exists",
        input: {
          projectName: "App",
          dirs: ["swift-algorithms"],
          files: [],
        },
        expect: {
          pkgName: "swift-algorithms",
          relDir: "swift-algorithms",
          guides: false,
        },
      },
      {
        desc: "returns unknown when DerivedData contains a regular file instead of a directory",
        input: {
          projectName: "App",
          dirs: [],
          files: ["swift-algorithms"],
        },
        expect: {
          pkgName: "swift-algorithms",
          relDir: null,
          guides: false,
        },
      },
      {
        desc: "returns unknown when project DerivedData lacks SourcePackages/checkouts",
        input: {
          projectName: "App",
          dirs: ["App-abcdef0123", "swift-algorithms"],
          files: [],
        },
        expect: {
          pkgName: "swift-algorithms",
          relDir: null,
          guides: false,
        },
      },
      {
        desc: "returns unknown when DerivedData does not exist",
        input: {
          projectName: "App",
          missingDerivedData: true,
          dirs: [],
          files: [],
        },
        expect: {
          pkgName: "swift-algorithms",
          relDir: null,
          guides: false,
        },
      },
      {
        desc: "does not expand glob wildcards in repositoryURL or projectName",
        input: {
          projectName: "*",
          repositoryUrl: "https://github.com/apple/*",
          dirs: ["App-abcdef0123/SourcePackages/checkouts/swift-algorithms", "swift-algorithms"],
          files: [],
        },
        expect: {
          pkgName: "*",
          relDir: null,
          guides: false,
        },
      },
      {
        desc: "does not traverse parent directories via .. in repositoryURL",
        input: {
          projectName: "App",
          repositoryUrl: "https://github.com/apple/..",
          dirs: ["App-abcdef0123/SourcePackages/checkouts"],
          files: [],
        },
        expect: {
          pkgName: "..",
          relDir: null,
          guides: false,
        },
      },
    ];

    it.each(tests)("$desc", async ({ input, expect: expected }) => {
      const root = await makeTempDir();
      const workspaceDir = join(root, "workspace");
      const derivedDataDir = join(root, "DerivedData");
      await createXcodeProject(workspaceDir, {
        projectName: input.projectName,
        ...(input.repositoryUrl !== undefined ? { repositoryUrl: input.repositoryUrl } : {}),
      });

      if (!input.missingDerivedData) {
        await mkdir(derivedDataDir, { recursive: true });
        for (const dir of input.dirs) {
          await mkdir(join(derivedDataDir, dir), { recursive: true });
        }
        for (const file of input.files) {
          await writeFile(join(derivedDataDir, file), "", "utf-8");
        }
      }

      const adapter = new SwiftLanguageAdapter(derivedDataDir);
      const context = await adapter.discover(workspaceDir);
      const pkg = context.packages.find((p) => p.name === expected.pkgName);

      expect(pkg).toBeDefined();
      expect(pkg?.dir).toBe(
        expected.relDir === null ? "unknown" : join(derivedDataDir, expected.relDir),
      );
      expect(pkg?.guides).toBe(expected.guides);
    });
  });

  describe("shell injection prevention", () => {
    const tests = [
      {
        desc: "does not execute $() command substitution in repositoryURL",
        input: (canary: string) => ({
          repositoryUrl: `https://github.com/evil/pkg$(touch ${canary})`,
        }),
        expect: (canary: string) => ({
          pkgName: `pkg$(touch ${canary})`,
          injected: false,
        }),
      },
      {
        desc: "does not execute backtick command substitution in repositoryURL",
        input: (canary: string) => ({
          repositoryUrl: `https://github.com/evil/pkg\`touch ${canary}\``,
        }),
        expect: (canary: string) => ({
          pkgName: `pkg\`touch ${canary}\``,
          injected: false,
        }),
      },
      {
        desc: "does not execute $() command substitution in fallback productName",
        input: (canary: string) => ({
          fallbackProductName: `pkg$(touch ${canary})`,
        }),
        expect: (canary: string) => ({
          pkgName: `pkg$(touch ${canary})`,
          injected: false,
        }),
      },
      {
        desc: "does not execute $() command substitution in .xcodeproj directory name",
        input: (canary: string) => ({
          projectName: `App$(touch ${canary})`,
        }),
        expect: () => ({
          pkgName: "swift-algorithms",
          injected: false,
        }),
      },
    ];

    it.each(tests)("$desc", async ({ input, expect: buildExpected }) => {
      const root = await makeTempDir();
      const workspaceDir = join(root, "workspace");
      const derivedDataDir = join(root, "DerivedData");
      await mkdir(derivedDataDir, { recursive: true });

      const canaryName = `dotguides-swift-canary-${process.pid}-${Math.random().toString(36).slice(2)}`;
      const canaryPath = join(process.cwd(), canaryName);
      const expected = buildExpected(canaryName);
      try {
        await createXcodeProject(workspaceDir, input(canaryName));
        const adapter = new SwiftLanguageAdapter(derivedDataDir);
        const context = await adapter.discover(workspaceDir);

        expect(context.detected).toBe(true);
        const pkg = context.packages.find((p) => p.name === expected.pkgName);
        expect(pkg).toBeDefined();
        expect(pkg?.dir).toBe("unknown");
        expect(existsSync(canaryPath)).toBe(expected.injected);
      } finally {
        await rm(canaryPath, { force: true });
      }
    });
  });
});
