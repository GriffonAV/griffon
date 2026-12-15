import { useContext } from "react";
import { resolveFromPath } from "@/lib/utils";
import { evaluateCondition } from "@/manifest/engine/griffonTemplate";
import type { GriffonElement } from "@/manifest/types";
import { GriffonRuntimeContext } from "@/manifest/renderer/griffonRuntime";
import GriffonText from "@/manifest/elements/GriffonText";
import GriffonButton from "@/manifest/elements/GriffonButton";
import GriffonInput from "@/manifest/elements/GriffonInput";
import GriffonSelect from "@/manifest/elements/GriffonSelect";
import GriffonSwitch from "@/manifest/elements/GriffonSwitch";
import GriffonCheckbox from "@/manifest/elements/GriffonCheckbox";
import GriffonTabs from "@/manifest/elements/GriffonTabs";
import GriffonBadge from "@/manifest/elements/GriffonBadge";
import GriffonProgress from "@/manifest/elements/GriffonProgress";
import GriffonCard from "@/manifest/elements/GriffonCard";
import GriffonDivider from "@/manifest/elements/GriffonDivider";
import GriffonTable from "@/manifest/elements/GriffonTable";
import GriffonGroup from "@/manifest/elements/GriffonGroup";
import GriffonRow from "@/manifest/elements/GriffonRow";
import GriffonColumn from "@/manifest/elements/GriffonColumn";
import GriffonFileSelect from "@/manifest/elements/GriffonFileSelect";
import GriffonFileSelectButton from "@/manifest/elements/GriffonFileSelectButton";

import CleanerCandidateList from "@/plugins/cleaner/CleanerCandidateList";
import CleanerDeleteResult from "@/plugins/cleaner/CleanerDeleteResult.tsx";
import CleanerRunOverview from "@/plugins/cleaner/CleanerRunOverview.tsx";
import CleanerFileTypeSelector from "@/plugins/cleaner/CleanerFileTypeSelector";
import CleanerDryRunToggle from "@/plugins/cleaner/CleanerDryRunToggle.tsx";

import ScannerTable from "@/plugins/scanner/ScannerTable";
import ScannerTargetTable from "@/plugins/scanner/ScannerTargetTable"
import ScannerDatabasePanel from "@/plugins/scanner/ScannerDatabasePanel";
import NmapScanResults from "@/plugins/nmap/NmapScanResults";
import NmapScanForm from "@/plugins/nmap/NmapScanForm";
import NmapHistory from "@/plugins/nmap/NmapHistory";


interface GriffonElementRendererProps {
  element: GriffonElement;
  store?: Record<string, unknown>;
  onAction?: (action: string, event?: unknown) => unknown;
}

export default function GriffonElementRenderer({
  element,
  store,
  onAction,
}: GriffonElementRendererProps) {
  const runtime = useContext(GriffonRuntimeContext);
  const resolvedStore = store ?? runtime?.store ?? {};
  const resolve = (path: string) => resolveFromPath(path, { store: resolvedStore });

  if (typeof element.visible_if === "string" && !evaluateCondition(element.visible_if, resolve)) {
    return null;
  }

  if (typeof element.disabled_if === "string" && evaluateCondition(element.disabled_if, resolve)) {
    element = { ...element, disabled: true } as GriffonElement;
  }

  const commonProps = {
    store: resolvedStore,
    onAction: onAction ?? runtime?.onAction,
  };

  const bindPath = typeof element.bind === "string" ? element.bind : undefined;
  const bindProps =
    bindPath && runtime
      ? {
          boundValue: resolveFromPath(bindPath, { store: resolvedStore }),
          onBoundChange: (value: unknown) => runtime.setBoundValue(bindPath, value),
        }
      : {};

  switch (element.type) {
    case "text":
      return <GriffonText {...commonProps} element={element} />;

    case "button":
      return <GriffonButton {...commonProps} element={element} />;

    case "group":
      return <GriffonGroup {...commonProps} element={element} />;

    case "card":
      return <GriffonCard {...commonProps} element={element} />;

    case "column":
      return <GriffonColumn {...commonProps} element={element} />;

    case "row":
      return <GriffonRow {...commonProps} element={element} />;

    case "divider":
      return <GriffonDivider {...commonProps} element={element} />;

    case "badge":
      return <GriffonBadge {...commonProps} element={element} />;

    case "checkbox":
      return <GriffonCheckbox {...commonProps} element={element} {...bindProps} />;

    case "input":
      return <GriffonInput {...commonProps} element={element} {...bindProps} />;

    case "progress":
      return <GriffonProgress {...commonProps} element={element} />;

    case "select":
      return <GriffonSelect {...commonProps} element={element} {...bindProps} />;

    case "switch":
      return <GriffonSwitch {...commonProps} element={element} {...bindProps} />;

    case "table":
      return <GriffonTable {...commonProps} element={element} {...bindProps} />;

    case "tabs":
      return <GriffonTabs {...commonProps} element={element} />;

    case "file_select":
      return <GriffonFileSelect {...commonProps} element={element} {...bindProps} />;

    case "file_select_button":
      return <GriffonFileSelectButton {...commonProps} element={element} {...bindProps} />;

    case "cleaner_candidate_list":
      return <CleanerCandidateList {...commonProps} element={element} />;

    case "cleaner_delete_result":
      return <CleanerDeleteResult {...commonProps} element={element} />;

    case "cleaner_run_overview":
      return <CleanerRunOverview {...commonProps} element={element} />;

    case "cleaner_file_type_selector":
      return <CleanerFileTypeSelector {...commonProps} element={element} />;

    case "cleaner_dry_run_toggle":
      return <CleanerDryRunToggle {...commonProps} element={element} />;

    case "scanner_table":
      return <ScannerTable {...commonProps} element={element} />;

    case "scanner_target_table":
      return <ScannerTargetTable {...commonProps} element={element} />;

    case "scanner_database_panel":
      return <ScannerDatabasePanel {...commonProps} element={element} />;

    case "nmap_scan_results":
      return <NmapScanResults {...commonProps} element={element} />;

    case "nmap_scan_form":
      return <NmapScanForm {...commonProps} element={element} />;

    case "nmap_history":
      return <NmapHistory {...commonProps} element={element} />;

    default:
      return null;
  }
}
