import { useContext } from "react";
import { resolveFromPath } from "@/lib/utils";
import { evaluateCondition } from "@/manifest/engine/griffonTemplate";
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
  element: any;
  store?: Record<string, any>;
  onAction?: (action: string, event?: any) => any;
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
    element = { ...element, disabled: true };
  }

  const commonProps = {
    element,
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
      return <GriffonText {...commonProps} />;

    case "button":
      return <GriffonButton {...commonProps} />;

    case "group":
      return <GriffonGroup {...commonProps} />;

    case "card":
      return <GriffonCard {...commonProps} />;

    case "column":
      return <GriffonColumn {...commonProps} />;

    case "row":
      return <GriffonRow {...commonProps} />;

    case "divider":
      return <GriffonDivider {...commonProps} />;

    case "badge":
      return <GriffonBadge {...commonProps} />;

    case "checkbox":
      return <GriffonCheckbox {...commonProps} {...bindProps} />;

    case "input":
      return <GriffonInput {...commonProps} {...bindProps} />;

    case "progress":
      return <GriffonProgress {...commonProps} />;

    case "select":
      return <GriffonSelect {...commonProps} {...bindProps} />;

    case "switch":
      return <GriffonSwitch {...commonProps} {...bindProps} />;

    case "table":
      return <GriffonTable {...commonProps} />;

    case "tabs":
      return <GriffonTabs {...commonProps} />;

    case "file_select":
      return <GriffonFileSelect {...commonProps} {...bindProps} />;

    case "file_select_button":
      return <GriffonFileSelectButton {...commonProps} />;

    case "cleaner_candidate_list":
      return <CleanerCandidateList {...commonProps} />;

    case "cleaner_delete_result":
      return <CleanerDeleteResult {...commonProps} />;

    case "cleaner_run_overview":
      return <CleanerRunOverview {...commonProps} />;

    case "cleaner_file_type_selector":
      return <CleanerFileTypeSelector {...commonProps} />;

    case "cleaner_dry_run_toggle":
      return <CleanerDryRunToggle {...commonProps} />;

    case "scanner_table":
      return <ScannerTable {...commonProps} />;

    case "scanner_target_table":
      return <ScannerTargetTable {...commonProps} />;

    case "scanner_database_panel":
      return <ScannerDatabasePanel {...commonProps} />;

    case "nmap_scan_results":
      return <NmapScanResults {...commonProps} />;

    case "nmap_scan_form":
      return <NmapScanForm {...commonProps} />;

    case "nmap_history":
      return <NmapHistory {...commonProps} />;

    default:
      return null;
  }
}
