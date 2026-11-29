import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { afterAll } from 'vitest';
import { buildApp } from '../lib/app.ts';

const outdirs: string[] = [];
afterAll(() => {
  for (const dir of outdirs) rmSync(dir, { recursive: true, force: true });
});

export const cdkJsonContext = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'cdk.json'), 'utf8'))
  .context as Record<string, unknown>;

export const exampleDomain = {
  domainName: 'app.example.com',
  hostedZoneId: 'Z0000000EXAMPLE',
  zoneName: 'example.com',
};

export function synth(context: Record<string, unknown> = {}) {
  const outdir = mkdtempSync(join(tmpdir(), 'aws-light-cdk-test-'));
  outdirs.push(outdir);
  const app = buildApp(new App({ outdir, context: { ...cdkJsonContext, ...context } }));
  app.synth();
  const stackList = app.node.children.filter((c): c is Stack => c instanceof Stack);
  const stacks = Object.fromEntries(stackList.map((s) => [s.node.id, Template.fromStack(s)]));
  const regions = Object.fromEntries(stackList.map((s) => [s.node.id, s.region]));
  const dependencies = Object.fromEntries(
    stackList.map((s) => [s.node.id, s.dependencies.map((d) => d.node.id).sort()]),
  );
  const report = JSON.parse(readFileSync(join(outdir, 'validation-report.json'), 'utf8'));
  return { app, stacks, regions, dependencies, report };
}

function resourceGraph(template: Template): Map<string, string[]> {
  const all = (template.toJSON().Resources ?? {}) as Record<
    string,
    { Properties?: unknown; DependsOn?: string | string[] }
  >;
  const collect = (value: unknown, found: Set<string>): Set<string> => {
    if (Array.isArray(value)) {
      for (const item of value) collect(item, found);
    } else if (value && typeof value === 'object') {
      const node = value as Record<string, unknown>;
      if (typeof node.Ref === 'string') found.add(node.Ref);
      const getAtt = node['Fn::GetAtt'];
      if (Array.isArray(getAtt)) found.add(String(getAtt[0]));
      else if (typeof getAtt === 'string') found.add(getAtt.split('.')[0]);
      const sub = node['Fn::Sub'];
      if (sub !== undefined) {
        const [text, variables] = Array.isArray(sub) ? [sub[0], sub[1] as Record<string, unknown>] : [sub, {}];
        for (const [, name] of String(text).matchAll(/\$\{([^!}][^}]*)\}/g)) {
          const full = name.trim();
          if (full in (variables ?? {})) continue;
          const id = full.split('.')[0];
          if (!id.startsWith('AWS::')) found.add(id);
        }
      }
      for (const item of Object.values(node)) collect(item, found);
    }
    return found;
  };
  return new Map(
    Object.entries(all).map(([id, resource]) => {
      const found = collect(resource.Properties, new Set<string>());
      for (const dependency of [resource.DependsOn ?? []].flat()) found.add(dependency);
      return [id, [...found].filter((dependency) => dependency in all)] as const;
    }),
  );
}

/** Detects circular dependencies among resources inside a synthesized CloudFormation template. */
export function resourceCycles(template: Template): string[][] {
  const graph = resourceGraph(template);
  const cycles: string[][] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (id: string, path: string[]) => {
    state.set(id, 'visiting');
    for (const next of graph.get(id) ?? []) {
      if (state.get(next) === 'visiting') cycles.push([...path.slice(path.indexOf(next)), next]);
      else if (!state.has(next)) visit(next, [...path, next]);
    }
    state.set(id, 'done');
  };
  for (const id of graph.keys()) {
    if (!state.has(id)) visit(id, [id]);
  }
  return cycles;
}

/** Returns the set of resource logical IDs that `id` transitively depends on. */
export function createdAfter(template: Template, id: string): Set<string> {
  const graph = resourceGraph(template);
  const seen = new Set<string>();
  const walk = (current: string) => {
    for (const next of graph.get(current) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        walk(next);
      }
    }
  };
  walk(id);
  return seen;
}

export const violations = (report: { pluginReports: { violations: unknown[] }[] }) =>
  report.pluginReports.flatMap((p) => p.violations);

// biome-ignore lint/suspicious/noExplicitAny: Synthesized CloudFormation properties vary per resource type.
export type Resource = { Properties: Record<string, any>; DependsOn?: string[]; DeletionPolicy?: string };
export const resources = (template: Template, type: string) =>
  Object.entries(template.findResources(type) as Record<string, Resource>);
