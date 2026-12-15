// The measuring of a change to text a model reads (the split-batch recipe) lives in src/, which the
// recipe's check step runs and a script cannot ship; the comparison's modes and tests read it here.

export {
  type FoundPerRun,
  type MeasuredText,
  measureText,
  type TextComparison,
  type TextComparisonCall,
  type TextMeasureInput,
  type TextMeasuring,
  type TextVersion,
} from '../../src/checks/text-measure.ts';
