import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BUILTIN_WIDGET_CATALOG,
  DASHBOARD_SCHEMA_VERSION,
  PRESET_METRIC_CATALOG,
  appendWidgetToLayout,
  createDefaultDashboardStorage,
  exportDashboardConfigJson,
  importDashboardConfigJson,
  validateAndMigrateDashboardConfig,
} from '../src/lib/dashboardConfig.ts';

describe('dashboardConfig schema, presets & JSON persistence', () => {
  it('provides 2 built-in preset views and complete 9 builtin + 9 preset widget catalogs', () => {
    const def = createDefaultDashboardStorage();
    assert.equal(def.schemaVersion, DASHBOARD_SCHEMA_VERSION);
    assert.equal(def.views.length, 2);
    assert.equal(def.activeViewId, 'view-overview');
    assert.equal(def.views[1].name, '性能与容量预警');
    assert.equal(BUILTIN_WIDGET_CATALOG.length, 9);
    assert.equal(PRESET_METRIC_CATALOG.length, 9);

    const overviewIds = new Set(def.views[0].layout.map((it) => it.i));
    assert.ok(overviewIds.has('builtin:gauges'));
    assert.ok(overviewIds.has('preset:pod_restarts_1h'));
    assert.ok(overviewIds.has('preset:oom_killed'));
    assert.ok(overviewIds.has('preset:deploy_unavail'));
    assert.ok(overviewIds.has('preset:abnormal_pods'));

    const capacityIds = new Set(def.views[1].layout.map((it) => it.i));
    assert.ok(capacityIds.has('builtin:node_comparison'));
    assert.ok(capacityIds.has('preset:cpu_throttling_top5'));
    assert.ok(capacityIds.has('preset:mem_limit_ratio_top5'));
    assert.ok(capacityIds.has('preset:root_disk_usage'));
    assert.ok(capacityIds.has('preset:mem_request_ratio'));
    assert.ok(capacityIds.has('preset:kagent_resources'));
  });

  it('migrates legacy v1-v5 localStorage configs smoothly to latest schema without losing custom views or widgets', () => {
    const legacyV1 = {
      schemaVersion: 1,
      activeViewId: 'view-custom-duty',
      views: [
        {
          id: 'view-overview',
          name: '总览与故障急救',
          builtin: true,
          presetKey: 'overview',
          layout: [{ i: 'builtin:gauges', x: 0, y: 0, w: 5, h: 4 }],
        },
        {
          id: 'view-capacity',
          name: '单机性能与容量预警',
          builtin: true,
          presetKey: 'capacity',
          layout: [{ i: 'preset:root_disk_usage', x: 0, y: 0, w: 6, h: 2 }],
        },
        {
          id: 'view-custom-duty',
          name: '我的值班视图',
          builtin: false,
          layout: [{ i: 'custom:my_q', x: 0, y: 0, w: 3, h: 2 }],
        },
      ],
      customWidgets: [
        {
          id: 'custom:my_q',
          category: 'custom',
          title: '自定义负载',
          promql: 'avg(node_load5)',
          viz: 'stat',
          unit: '',
          scope: 'cluster',
        },
      ],
    };

    const migrated = validateAndMigrateDashboardConfig(legacyV1);
    assert.equal(migrated.error, undefined);
    assert.equal(migrated.migrated, true);
    assert.equal(migrated.config.schemaVersion, DASHBOARD_SCHEMA_VERSION);
    assert.equal(migrated.config.activeViewId, 'view-custom-duty');
    assert.equal(migrated.config.customWidgets.length, 1);

    const overviewView = migrated.config.views.find((v) => v.id === 'view-overview');
    assert.equal(overviewView?.layout.length, 9);
    const gaugeItem = overviewView?.layout.find((it) => it.i === 'builtin:gauges');
    assert.equal(gaugeItem?.h, 9);

    const capView = migrated.config.views.find((v) => v.id === 'view-capacity');
    assert.equal(capView?.name, '性能与容量预警');
    assert.ok(capView?.layout.some((it) => it.i === 'builtin:node_comparison'));
    const diskItem = capView?.layout.find((it) => it.i === 'preset:root_disk_usage');
    assert.equal(diskItem?.y, 4);
    assert.equal(diskItem?.h, 3);

    // Custom user view is preserved and rescaled to fine-grid rows
    const customView = migrated.config.views.find((v) => v.id === 'view-custom-duty');
    assert.ok(customView);
    assert.equal(customView?.layout[0]?.i, 'custom:my_q');
    assert.ok((customView?.layout[0]?.h ?? 0) >= 3);
  });

  it('appends new widgets below existing rows and avoids duplicates', () => {
    const def = createDefaultDashboardStorage();
    const layout = def.views[0].layout;
    const dup = appendWidgetToLayout(layout, 'builtin:gauges', []);
    assert.equal(dup.length, layout.length);

    const added = appendWidgetToLayout(layout, 'preset:kagent_resources', []);
    assert.equal(added.length, layout.length + 1);
    const last = added[added.length - 1];
    assert.equal(last.i, 'preset:kagent_resources');
    assert.equal(last.y, 22);
  });

  it('round-trips exported JSON with custom views & custom PromQL widgets cleanly', () => {
    const base = createDefaultDashboardStorage();
    base.customWidgets.push({
      id: 'custom:load5',
      category: 'custom',
      title: '节点 5 分钟负载',
      promql: 'avg(node_load5)',
      viz: 'stat',
      unit: '',
      scope: 'cluster',
      threshold: { warn: 4, crit: 8 },
      defaultSize: { w: 3, h: 3, minW: 2, minH: 3 },
    });
    base.views.push({
      id: 'view-custom-1',
      name: '值班大屏',
      builtin: false,
      layout: [{ i: 'custom:load5', x: 0, y: 0, w: 3, h: 3, minW: 2, minH: 3 }],
    });
    base.activeViewId = 'view-custom-1';

    const json = exportDashboardConfigJson(base);
    const imported = importDashboardConfigJson(json);
    assert.equal(imported.ok, true);
    assert.equal(imported.config?.activeViewId, 'view-custom-1');
    assert.equal(imported.config?.customWidgets.length, 1);
    assert.equal(imported.config?.customWidgets[0].promql, 'avg(node_load5)');
    assert.equal(imported.config?.views.length, 3);
  });

  it('rejects malformed or incompatible schema versions safely without throwing', () => {
    const badJson = importDashboardConfigJson('{broken');
    assert.equal(badJson.ok, false);
    assert.ok(badJson.error);

    const wrongVer = validateAndMigrateDashboardConfig({ schemaVersion: 99, views: [] });
    assert.ok(wrongVer.error);
    assert.equal(wrongVer.config.schemaVersion, DASHBOARD_SCHEMA_VERSION);
    assert.equal(wrongVer.config.views.length, 2);
  });
});
