#!/usr/bin/env bash
# Bisection script to find which test creates unwanted files/state
# Usage: ./find-polluter.sh <file_or_dir_to_check> <test_pattern>
# Example: ./find-polluter.sh '.git' 'src/**/*.test.ts'

set -euo pipefail

if [ $# -ne 2 ]; then
  echo "Usage: $0 <file_to_check> <test_pattern>"
  echo "Example: $0 '.git' 'src/**/*.test.ts'"
  exit 1
fi

POLLUTION_CHECK="$1"
TEST_PATTERN="$2"

echo "🔍 Searching for test that creates: $POLLUTION_CHECK"
echo "Test pattern: $TEST_PATTERN"
echo ""

# 仅处理本脚本创建的诊断流程；已有污染状态会使结果失真。
if [ -e "$POLLUTION_CHECK" ]; then
  echo "Pollution target already exists before testing: $POLLUTION_CHECK" >&2
  exit 3
fi

# Use a private NUL-delimited list so spaces and special characters stay intact.
LIST_FILE=$(mktemp)
cleanup() {
  rm -f -- "$LIST_FILE"
}
trap cleanup EXIT

find . -path "$TEST_PATTERN" -print0 | sort -z > "$LIST_FILE"
mapfile -d '' -t TEST_FILES < "$LIST_FILE"
TOTAL=${#TEST_FILES[@]}

echo "Found $TOTAL test files"
echo ""

COUNT=0
for TEST_FILE in "${TEST_FILES[@]}"; do
  COUNT=$((COUNT + 1))

  echo "[$COUNT/$TOTAL] Testing: $TEST_FILE"

  # Preserve test output and status; a failed test cannot be classified as clean.
  if npm test -- "$TEST_FILE"; then
    TEST_STATUS=0
  else
    TEST_STATUS=$?
  fi

  # Check if pollution appeared
  if [ -e "$POLLUTION_CHECK" ]; then
    echo ""
    echo "🎯 FOUND POLLUTER!"
    echo "   Test: $TEST_FILE"
    echo "   Created: $POLLUTION_CHECK"
    echo ""
    echo "Pollution details:"
    ls -la "$POLLUTION_CHECK"
    echo ""
    echo "To investigate:"
    printf '  npm test -- %q    # Run just this test\n' "$TEST_FILE"
    printf '  cat -- %q         # Review test code\n' "$TEST_FILE"
    exit 1
  fi

  if [ "$TEST_STATUS" -ne 0 ]; then
    echo "Test command failed with exit code $TEST_STATUS; pollution result is inconclusive." >&2
    exit 2
  fi
done

echo ""
echo "✅ No polluter found - all tests clean!"
exit 0
