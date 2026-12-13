for pkg in packages/workflow-core packages/memory-adapter packages/storage-postgres plugins/platform plugins/platform-backend packages/backend; do
  echo "=== $pkg ==="
  find "$pkg/src" -name "*.ts" -o -name "*.tsx" | wc -l | xargs echo "Total TS/TSX files:"
  find "$pkg/src" -name "*.test.*" -o -name "*.spec.*" | wc -l | xargs echo "Test files:"
done

