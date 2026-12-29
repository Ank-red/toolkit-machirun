// @ankred/toolkit-dev 1.5.1 の .ts 直結サブパス公開（packageVerify.ts）に対する型定義（1.5.2 公開後は不要）
export interface VerifyDistExportsSyncOptions {
  rootDir: string;
  expectedFiles: Record<string, string>;
  distDir?: string;
  allowExtraDistFiles?: boolean;
  forbidBunGlobal?: boolean;
}

export interface VerifyDistExportsSyncResult {
  files: string[];
  runtimeFiles: string[];
}

export interface VerifyPackageJsonFilesOptions {
  rootDir: string;
  requireNormalizedBinPaths?: boolean;
  requireFilesCoverage?: boolean;
}

export interface VerifyPackageJsonFilesResult {
  checkedTargets: string[];
  checkedFilesEntries: string[];
}

export declare function listFilesRecursive(
  dir: string,
  root?: string,
): string[];
export declare function verifyDistExportsSync(
  options: VerifyDistExportsSyncOptions,
): VerifyDistExportsSyncResult;
export declare function verifyPackageJsonFiles(
  options: VerifyPackageJsonFilesOptions,
): VerifyPackageJsonFilesResult;
