import { NextRequest, NextResponse } from 'next/server';
import { getParticipantTrials, withResultsLock } from '@/lib/results';
import { getTrialConfigs } from '@/lib/manifest';
import { generateTrials } from '@/lib/trials';
import { isValidParticipant } from '@/lib/participants';
import { TRIALS_CONFIG_PATH } from '@/lib/paths';
import { getSyntheticTaskUrl, getSyntheticSiteConfigs, SYNTHETIC_PROVIDER } from '@/lib/synthetic-websites';
import { WebsiteMode } from '@/types';
import fs from 'fs/promises';

export async function GET(req: NextRequest) {
  const participantId = req.nextUrl.searchParams.get('participantId');
  const websiteMode = (req.nextUrl.searchParams.get('websiteMode') || 'real') as WebsiteMode;
  if (!participantId) {
    return NextResponse.json({ error: 'Missing participantId' }, { status: 400 });
  }
  if (!['real', 'synthetic'].includes(websiteMode)) {
    return NextResponse.json({ error: 'Invalid websiteMode' }, { status: 400 });
  }

  const valid = await isValidParticipant(participantId);
  if (!valid) {
    return NextResponse.json({ error: 'Invalid participant ID' }, { status: 404 });
  }

  // --- Synthetic mode backed by the VPS: tasks come from the hosted sites -----
  if (websiteMode === 'synthetic' && SYNTHETIC_PROVIDER === 'mind2web') {
    let configs;
    try {
      configs = await getSyntheticSiteConfigs(participantId);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to load synthetic sites';
      return NextResponse.json({ error: message }, { status: 502 });
    }

    let synthTrials = await getParticipantTrials(participantId, 'synthetic');
    if (!synthTrials || synthTrials.length === 0) {
      synthTrials = await withResultsLock(async (data) => {
        if (data[participantId]?.synthetic_trials?.length) return data[participantId].synthetic_trials!;
        const generated = generateTrials(configs);
        const existing = data[participantId] || { trials: [] };
        data[participantId] = { ...existing, synthetic_trials: generated };
        return generated;
      });
    }

    const urlBySlug = new Map(configs.map((c) => [c.slug, c.site_url ?? '']));
    const tasks = synthTrials.map((t) => ({
      task_prompt: t.task_prompt,
      site_url: urlBySlug.get(t.slug) ?? '',
      group: t.group,
      slug: t.slug,
    }));
    const currentTaskIndex = synthTrials.findIndex((t) => !t.completed);
    return NextResponse.json({
      tasks,
      currentTaskIndex: currentTaskIndex === -1 ? tasks.length : currentTaskIndex,
      totalTasks: tasks.length,
      websiteMode,
    });
  }

  // --- Real mode (and local/huggingface synthetic): fixed task config ---------
  let trials = await getParticipantTrials(participantId, 'real');

  if (!trials || trials.length === 0) {
    trials = await withResultsLock(async (data) => {
      if (data[participantId]?.trials?.length > 0) return data[participantId].trials;
      const configs = await getTrialConfigs();
      const generated = generateTrials(configs);
      data[participantId] = { ...(data[participantId] || {}), trials: generated };
      return generated;
    });
  }

  const trialsConfig = JSON.parse(await fs.readFile(TRIALS_CONFIG_PATH, 'utf-8'));

  const baseTasks = trialsConfig.map((config: { task_prompt: string; site_url?: string; group: string; slug: string }) => ({
    task_prompt: config.task_prompt,
    site_url: config.site_url ?? '',
    group: config.group,
    slug: config.slug,
  }));
  const tasks = websiteMode === 'synthetic'
    ? await Promise.all(baseTasks.map(async (task: {
      task_prompt: string;
      site_url: string;
      group: string;
      slug: string;
    }) => ({
      ...task,
      site_url: await getSyntheticTaskUrl(task),
    })))
    : baseTasks;

  const currentTaskIndex = trials!.findIndex(t => !t.completed);

  return NextResponse.json({
    tasks,
    currentTaskIndex: currentTaskIndex === -1 ? tasks.length : currentTaskIndex,
    totalTasks: tasks.length,
    websiteMode,
  });
}
