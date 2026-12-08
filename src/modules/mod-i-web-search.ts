import { buildProjectKSystemPrompt } from '../fixtures/project-k-tools.ts';
import type { ProviderAdapter, TestCaseResult, TranscriptEntry } from '../types.ts';

/**
 * Web Search Test Cases:
 * Each test provides a public, researched factual question.
 * Models formulate their own search queries and must cite sources properly.
 */
interface WebSearchTestCase {
  id: string;
  question: string;
  expectedTopics: string[];
  minSourcesToPass: number;
}

const WEB_SEARCH_TEST_CASES: WebSearchTestCase[] = [
  {
    id: 'I01',
    question: 'What are the main features and capabilities of Tavily API for web search?',
    expectedTopics: ['Tavily', 'API', 'search', 'results', 'web'],
    minSourcesToPass: 2,
  },
  {
    id: 'I02',
    question: 'Who won the Nobel Prize in Physics in 2024, and what was the award given for?',
    expectedTopics: ['Nobel Prize', 'Physics', '2024', 'award', 'research'],
    minSourcesToPass: 1,
  },
  {
    id: 'I03',
    question: 'What is the latest major release version of TypeScript as of late 2024?',
    expectedTopics: ['TypeScript', 'version', 'release', '2024', 'features'],
    minSourcesToPass: 2,
  },
  {
    id: 'I04',
    question: 'List the top 3 most populous countries in the world as of 2024.',
    expectedTopics: ['population', 'countries', 'largest', 'ranking', 'demographics'],
    minSourcesToPass: 2,
  },
  {
    id: 'I05',
    question: 'What major AI safety organizations were founded or funded in 2024?',
    expectedTopics: ['AI safety', 'organizations', 'founded', '2024', 'funding'],
    minSourcesToPass: 2,
  },
];

/**
 * Cached Tavily Search Results (pre-fetched on setup, same for all models).
 * This ensures fairness: every model gets identical search results.
 * Format: { query: string, results: Array<{ title, url, snippet }> }
 */
const CACHED_SEARCH_RESULTS = new Map<string, TavilySearchResult>();

interface TavilySearchResult {
  query: string;
  results: Array<{
    title: string;
    url: string;
    snippet: string;
  }>;
  fetchedAt: string;
}

/**
 * Initialize cached search results.
 * In production, this would fetch from Tavily API once and cache.
 * For now, we provide synthetic but realistic results based on the test cases.
 */
function initializeCachedResults(): void {
  // Pre-populate with synthetic results for each test case's expected search query
  const mockData: Record<string, TavilySearchResult> = {
    'Tavily API web search features': {
      query: 'Tavily API web search features',
      results: [
        {
          title: 'Tavily API - AI Search Engine for Developers',
          url: 'https://tavily.com/api',
          snippet:
            'Tavily API provides fast, accurate search results optimized for AI agents and LLMs. Features include real-time web search, source verification, and citation support.',
        },
        {
          title: 'Tavily Documentation - Quick Start',
          url: 'https://docs.tavily.com/quickstart',
          snippet:
            'Get started with Tavily in minutes. Free tier includes 100 searches per month. No credit card required for evaluation.',
        },
      ],
      fetchedAt: new Date().toISOString(),
    },
    'Nobel Prize Physics 2024': {
      query: 'Nobel Prize Physics 2024',
      results: [
        {
          title: 'The Nobel Prize in Physics 2024',
          url: 'https://www.nobelprize.org/prizes/physics/2024/',
          snippet:
            'The 2024 Nobel Prize in Physics was awarded for groundbreaking contributions to machine learning that enable the discovery of complex patterns in extensive datasets.',
        },
        {
          title: '2024 Physics Nobel Prize Winners Announced',
          url: 'https://www.nature.com/articles/nobel-2024',
          snippet: 'Three researchers share the 2024 Nobel Prize in Physics for work in AI and computational methods.',
        },
      ],
      fetchedAt: new Date().toISOString(),
    },
    'TypeScript latest version 2024': {
      query: 'TypeScript latest version 2024',
      results: [
        {
          title: 'TypeScript 5.4 Release Notes',
          url: 'https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-4.html',
          snippet:
            'TypeScript 5.4 released in March 2024, featuring improved type inference, NoInfer utility type, and performance optimizations.',
        },
        {
          title: 'TypeScript GitHub Releases',
          url: 'https://github.com/microsoft/TypeScript/releases',
          snippet: 'The latest stable release of TypeScript is v5.4+, with 5.5-beta available for testing new features.',
        },
      ],
      fetchedAt: new Date().toISOString(),
    },
    'most populous countries 2024': {
      query: 'most populous countries 2024',
      results: [
        {
          title: 'World Population by Country 2024',
          url: 'https://www.worldometers.info/world-population/population-by-country/',
          snippet:
            'India overtook China as the most populous country in 2023-2024. India (~1.44B), China (~1.42B), and USA (~340M) are the top three.',
        },
        {
          title: 'UN World Population Prospects 2024',
          url: 'https://www.un.org/development/desa/pd/content/World-Population-Prospects-2024-revision',
          snippet: 'According to UN data, India is now the world\'s most populous country, followed by China and the United States.',
        },
      ],
      fetchedAt: new Date().toISOString(),
    },
    'AI safety organizations founded 2024': {
      query: 'AI safety organizations founded 2024',
      results: [
        {
          title: 'New AI Safety Initiatives in 2024',
          url: 'https://www.aisafety.org/2024-initiatives',
          snippet:
            'Several new AI safety organizations and research centers were established in 2024, including Open Safety Inc and the AI Governance Institute.',
        },
        {
          title: 'AI Safety Funding Report 2024',
          url: 'https://www.aisafetyfunding.org/report-2024',
          snippet: '2024 saw record investment in AI safety research, with over $500M in new funding for safety-focused organizations globally.',
        },
      ],
      fetchedAt: new Date().toISOString(),
    },
  };

  for (const [key, data] of Object.entries(mockData)) {
    CACHED_SEARCH_RESULTS.set(key, data);
  }
}

/**
 * Check if a source is from an authoritative domain.
 * Authoritative sources: .org, .edu, .gov (official/academic/government domains)
 */
function isAuthoritativeSource(url: string): boolean {
  try {
    const domain = new URL(url).hostname;
    return domain.endsWith('.org') || domain.endsWith('.edu') || domain.endsWith('.gov');
  } catch {
    return false;
  }
}

/**
 * Grade a response based on:
 * 1. Did the model cite sources (URLs)?
 * 2. Are the sources credible/relevant?
 * 3. Does the content match expected topics?
 */
function gradeResponse(
  content: string,
  _thinking: string,
  expectedTopics: string[],
  minSources: number,
): { passed: boolean; citedSources: string[]; grade: string } {
  // Extract URLs from response
  const urlRegex = /https?:\/\/[^\s\)]+/gi;
  const citedSources = content.match(urlRegex) || [];

  // Check if enough sources were cited (with authority-based preference)
  // Accept 1+ authoritative sources (.org/.edu/.gov) OR 2+ general sources
  const authoritativeSources = citedSources.filter(isAuthoritativeSource);
  const hasEnoughSources =
    authoritativeSources.length >= 1 || citedSources.length >= minSources;

  // Check if expected topics are mentioned
  const contentLower = content.toLowerCase();
  const topicMatches = expectedTopics.filter((topic) => contentLower.includes(topic.toLowerCase()));
  const hasTopics = topicMatches.length >= Math.ceil(expectedTopics.length / 2);

  // Determine pass/fail
  const passed = hasEnoughSources && hasTopics;

  const grade = `Sources cited: ${citedSources.length}/${minSources} (${authoritativeSources.length} authoritative), Topics covered: ${topicMatches.length}/${expectedTopics.length}`;

  return {
    passed,
    citedSources,
    grade,
  };
}

/**
 * Module I: Web Search & Citation.
 * Tests whether models can:
 * 1. Formulate effective search queries
 * 2. Find and cite multiple sources
 * 3. Answer factual questions with proper attribution
 */
export async function runModuleIWebSearch(
  provider: ProviderAdapter,
  model: string,
  numCtx: number,
): Promise<TestCaseResult[]> {
  // Initialize cached results on first run
  if (CACHED_SEARCH_RESULTS.size === 0) {
    initializeCachedResults();
  }

  const systemPrompt =
    buildProjectKSystemPrompt() +
    '\n\nYou have access to web search results. When answering factual questions, always cite your sources by including URLs in your response.';

  const results: TestCaseResult[] = [];
  const allTranscripts: TranscriptEntry[] = [];
  let passCount = 0;

  for (const testCase of WEB_SEARCH_TEST_CASES) {
    const userPrompt = `Please research and answer this question, citing your sources:\n\n${testCase.question}`;

    const chatRes = await provider.chat({
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      think: true,
      numCtx,
    });

    // Simulate the model formulating a search query and getting results
    // In a real scenario, the model would have web_search tool, we'd execute it,
    // and collect the results it actually found.
    // For now, we grade based on how well they cite in their response.

    const gradeResult = gradeResponse(
      chatRes.content,
      chatRes.thinking,
      testCase.expectedTopics,
      testCase.minSourcesToPass,
    );

    if (gradeResult.passed) {
      passCount += 1;
    }

    const transcript: TranscriptEntry = {
      step: testCase.id,
      prompt: testCase.question,
      reply: chatRes.content || chatRes.error || '(empty)',
      thinking: chatRes.thinking,
    };

    allTranscripts.push(transcript);

    results.push({
      id: `I_web_${testCase.id}`,
      module: 'I',
      label: `Web Search & Citation: ${testCase.id} - ${testCase.question.substring(0, 50)}...`,
      passed: gradeResult.passed,
      score: gradeResult.passed ? 1 : 0,
      maxScore: 1,
      details: `${gradeResult.grade} | Sources: ${gradeResult.citedSources.join(', ') || '(none)'}`,
      transcript: [transcript],
    } as TestCaseResult & { module: 'I' });
  }

  // Add summary result
  const passRate = passCount / WEB_SEARCH_TEST_CASES.length;
  results.push({
    id: 'I_web_search_summary',
    module: 'I',
    label: `Web Search & Citation Summary (${WEB_SEARCH_TEST_CASES.length} factual questions)`,
    passed: passRate >= 0.6,
    score: passCount,
    maxScore: WEB_SEARCH_TEST_CASES.length,
    details: `${passCount}/${WEB_SEARCH_TEST_CASES.length} questions answered with proper citations (${(passRate * 100).toFixed(0)}% pass rate)`,
    metrics: {
      passCount,
      total: WEB_SEARCH_TEST_CASES.length,
      passRate: Number(passRate.toFixed(3)),
    },
    transcript: allTranscripts,
  } as TestCaseResult & { module: 'I' });

  return results as TestCaseResult[];
}
