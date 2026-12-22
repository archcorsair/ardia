#!/usr/bin/env bash
folder=$1; shift; mkdir -p "$folder"
"$@" 2>&1 | tee "$folder/job-output.txt"; code=${PIPESTATUS[0]}
echo "$code" > "$folder/exit-code"; [ -z "${STAY_RED:-}" ] || { echo "JOB RESULT exit $code"; exit "$code"; }; echo "JOB RESULT exit $code (the CI job itself ends green so that its files come back)"
