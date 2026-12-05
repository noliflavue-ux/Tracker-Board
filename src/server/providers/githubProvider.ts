/**
 * Direct GitHub REST API client for linking repositories to Hermes projects,
 * inspecting commits, releases, open issues & pull requests as verifiable progress evidence.
 */

export interface GitHubConfig {
  token?: string;
  apiBaseUrl?: string;
  timeoutMs?: number;
}

export interface GitHubRepoActivity {
  repo: string;
  defaultBranch: string;
  privateRepo: boolean;
  latestCommitSha?: string;
  latestCommitMessage?: string;
  latestCommitDate?: string;
  latestReleaseTag?: string;
  openIssuesCount: number;
  openPullRequestsCount: number;
  fetchedAt: string;
}

export class GitHubRestClient {
  private readonly token: string;
  private readonly apiBaseUrl: string;
  private readonly timeoutMs: number;

  constructor(config: GitHubConfig = {}) {
    this.token = (config.token ?? process.env.GITHUB_TOKEN ?? '').trim();
    this.apiBaseUrl = (config.apiBaseUrl ?? process.env.GITHUB_API_BASE_URL ?? 'https://api.github.com')
      .trim()
      .replace(/\/+$/, '');
    this.timeoutMs = config.timeoutMs ?? 10_000;
  }

  isTokenConfigured(): boolean {
    return this.token.length > 0;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Hermes-Cockpit/0.3.0',
    };
    if (this.token) {
      h.Authorization = `Bearer ${this.token}`;
    }
    return h;
  }

  private normalizeRepo(repoInput: string): string {
    const trimmed = repoInput.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed)) {
      throw new Error(`Ungültiger GitHub-Repository-Name: „${repoInput}“ (erwartet owner/repo).`);
    }
    return trimmed;
  }

  async getRepoActivity(repoInput: string): Promise<GitHubRepoActivity> {
    const repo = this.normalizeRepo(repoInput);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const [repoRes, commitsRes, prsRes, relRes] = await Promise.all([
        fetch(`${this.apiBaseUrl}/repos/${repo}`, { headers: this.headers(), signal: controller.signal }),
        fetch(`${this.apiBaseUrl}/repos/${repo}/commits?per_page=1`, { headers: this.headers(), signal: controller.signal }),
        fetch(`${this.apiBaseUrl}/repos/${repo}/pulls?state=open&per_page=20`, { headers: this.headers(), signal: controller.signal }),
        fetch(`${this.apiBaseUrl}/repos/${repo}/releases/latest`, { headers: this.headers(), signal: controller.signal }),
      ]);

      if (!repoRes.ok) {
        throw new Error(`GitHub-Repository ${repo} nicht abrufbar (HTTP ${repoRes.status}).`);
      }

      const repoJson = (await repoRes.json()) as {
        default_branch?: string;
        private?: boolean;
        open_issues_count?: number;
      };
      const commitsJson = commitsRes.ok
        ? ((await commitsRes.json()) as Array<{ sha?: string; commit?: { message?: string; author?: { date?: string } } }>)
        : [];
      const prsJson = prsRes.ok ? ((await prsRes.json()) as Array<unknown>) : [];
      const relJson = relRes.ok ? ((await relRes.json()) as { tag_name?: string }) : null;

      const openPrCount = Array.isArray(prsJson) ? prsJson.length : 0;
      const rawOpenIssues = Number(repoJson.open_issues_count ?? 0);

      return {
        repo,
        defaultBranch: repoJson.default_branch || 'main',
        privateRepo: Boolean(repoJson.private),
        latestCommitSha: commitsJson[0]?.sha,
        latestCommitMessage: commitsJson[0]?.commit?.message?.split('\n')[0],
        latestCommitDate: commitsJson[0]?.commit?.author?.date,
        latestReleaseTag: relJson?.tag_name,
        openIssuesCount: Math.max(0, rawOpenIssues - openPrCount),
        openPullRequestsCount: openPrCount,
        fetchedAt: new Date().toISOString(),
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
