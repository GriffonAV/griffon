import GriffonText from "@/components/griffon/GriffonText";
import GriffonButton from "@/components/griffon/GriffonButton";
import GriffonInput from "@/components/griffon/GriffonInput";
import GriffonSelect from "@/components/griffon/GriffonSelect";
import GriffonSwitch from "@/components/griffon/GriffonSwitch";
import GriffonCheckbox from "@/components/griffon/GriffonCheckbox";
import GriffonTabs from "@/components/griffon/GriffonTabs";
import GriffonBadge from "@/components/griffon/GriffonBadge";
import GriffonProgress from "@/components/griffon/GriffonProgress";
import GriffonRange from "@/components/griffon/GriffonRange";
import GriffonSegmentedSelect from "@/components/griffon/GriffonSegmentedSelect";
import GriffonCard from "@/components/griffon/GriffonCard";
import GriffonDivider from "@/components/griffon/GriffonDivider";
import GriffonTable from "@/components/griffon/GriffonTable";
import GriffonGroup from "@/components/griffon/GriffonGroup";
import GriffonRow from "@/components/griffon/GriffonRow";
import GriffonColumn from "@/components/griffon/GriffonColumn";
import GriffonFileSelect from "@/components/griffon/GriffonFileSelect";
import GriffonFileSelectButton from "@/components/griffon/GriffonFileSelectButton";

import CleanerTable from "@/components/griffon/CleanerTable";
import CleanerCandidateList from "@/components/griffon/CleanerCandidateList";
import CleanerDeleteResult from "@/components/griffon/CleanerDeleteResult.tsx";
import CleanerRunOverview from "@/components/griffon/CleanerRunOverview.tsx";
import CleanerFileTypeSelector from "@/components/griffon/CleanerFileTypeSelector";
import CleanerDryRunToggle from "@/components/griffon/CleanerDryRunToggle.tsx";

import ScannerTable from "@/components/griffon/ScannerTable";
import ScannerTargetTable from "@/components/griffon/ScannerTargetTable";
import NmapScanResults from "@/components/griffon/NmapScanResults";
import NmapScanForm from "@/components/griffon/NmapScanForm";
import NmapHistory from "@/components/griffon/NmapHistory";
import type { GriffonActionHandler, GriffonElement, GriffonStore } from "@/components/types";
import { prepareElement } from "@/lib/griffonElement";
import type { ActionState } from "@/lib/griffonStore";

const idleActionState: ActionState = {
  isBusy: false,
  pendingAction: null,
  pendingTarget: null,
  error: null,
};

interface GriffonElementRendererProps {
  element: GriffonElement;
  store?: GriffonStore;
  onAction?: GriffonActionHandler;
  actionState?: ActionState;
}

export default function GriffonElementRenderer({
  element,
  store = {},
  onAction,
  actionState = idleActionState,
}: GriffonElementRendererProps) {
  const preparedElement = prepareElement(element, store, actionState);
  if (!preparedElement) return null;

  const commonProps = {
    store,
    onAction,
    actionState,
  };

  switch (preparedElement.type) {
    case "text":
      return <GriffonText element={preparedElement} {...commonProps} />;

    case "button":
      return <GriffonButton element={preparedElement} {...commonProps} />;

    case "group":
      return <GriffonGroup element={preparedElement} {...commonProps} />;

    case "card":
      return <GriffonCard element={preparedElement} {...commonProps} />;

    case "column":
      return <GriffonColumn element={preparedElement} {...commonProps} />;

    case "row":
      return <GriffonRow element={preparedElement} {...commonProps} />;

    case "divider":
      return <GriffonDivider element={preparedElement} {...commonProps} />;

    case "badge":
      return <GriffonBadge element={preparedElement} {...commonProps} />;

    case "checkbox":
      return <GriffonCheckbox element={preparedElement} {...commonProps} />;

    case "input":
      return <GriffonInput element={preparedElement} {...commonProps} />;

    case "progress":
      return <GriffonProgress element={preparedElement} {...commonProps} />;

    case "range":
      return <GriffonRange element={preparedElement} {...commonProps} />;

    case "segmented_select":
      return <GriffonSegmentedSelect element={preparedElement} {...commonProps} />;

    case "select":
      return <GriffonSelect element={preparedElement} {...commonProps} />;

    case "switch":
      return <GriffonSwitch element={preparedElement} {...commonProps} />;

    case "table":
      return <GriffonTable element={preparedElement} {...commonProps} />;

    case "tabs":
      return <GriffonTabs element={preparedElement} {...commonProps} />;

    case "file_select":
      return <GriffonFileSelect element={preparedElement} {...commonProps} />;

    case "file_select_button":
      return <GriffonFileSelectButton element={preparedElement} {...commonProps} />;

    case "cleaner_table":
      return <CleanerTable element={preparedElement} {...commonProps} />;

    case "cleaner_candidate_list":
      return <CleanerCandidateList element={preparedElement} {...commonProps} />;

    case "cleaner_delete_result":
      return <CleanerDeleteResult element={preparedElement} {...commonProps} />;

    case "cleaner_run_overview":
      return <CleanerRunOverview element={preparedElement} {...commonProps} />;

    case "cleaner_file_type_selector":
      return <CleanerFileTypeSelector element={preparedElement} {...commonProps} />;

    case "cleaner_dry_run_toggle":
      return <CleanerDryRunToggle element={preparedElement} {...commonProps} />;

    case "scanner_table":
      return <ScannerTable element={preparedElement} {...commonProps} />;

    case "scanner_target_table":
      return <ScannerTargetTable element={preparedElement} {...commonProps} />;

    case "nmap_scan_results":
      return <NmapScanResults element={preparedElement} {...commonProps} />;

    case "nmap_scan_form":
      return <NmapScanForm element={preparedElement} {...commonProps} />;

    case "nmap_history":
      return <NmapHistory element={preparedElement} {...commonProps} />;

    default:
      return null;
  }
}
