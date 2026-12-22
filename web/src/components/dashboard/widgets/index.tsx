// Widget registry: WidgetId -> component. The id, title, allowed widths and
// data needs of every card are in src/lib/dashboardLayout.ts (WIDGETS); this
// file only maps each id to its component. The Record type makes tsc fail
// until every card in WIDGETS has a component here.
//
// To add a card: 1) write the component (props: WidgetProps), 2) add an entry
// to WIDGETS, 3) add one line below. It then shows up in "Add card".
import type { ComponentType } from 'react';
import type { WidgetId } from '../../../lib/dashboardLayout';
import type { WidgetProps } from '../types';
import { ActiveTestsWidget, ErrorsWidget, KpisWidget, LatencyWidget, PerformanceOverviewWidget, RecentRunsWidget, RpsVusWidget, SloWidget } from './core';
import { AlertsWidget, HealthWidget, SlowestEndpointsWidget, TrendWidget, WorkersWidget } from './ops';
import { FailedRunsWidget, RegressionWidget, SchedulesWidget } from './overview';

export const WIDGET_COMPONENTS: Record<WidgetId, ComponentType<WidgetProps>> = {
  kpis: KpisWidget,
  'active-tests': ActiveTestsWidget,
  'performance-overview': PerformanceOverviewWidget,
  slo: SloWidget,
  'rps-vus': RpsVusWidget,
  latency: LatencyWidget,
  errors: ErrorsWidget,
  'recent-runs': RecentRunsWidget,
  workers: WorkersWidget,
  health: HealthWidget,
  'slowest-endpoints': SlowestEndpointsWidget,
  trend: TrendWidget,
  alerts: AlertsWidget,
  regression: RegressionWidget,
  schedules: SchedulesWidget,
  'failed-runs': FailedRunsWidget,
};
