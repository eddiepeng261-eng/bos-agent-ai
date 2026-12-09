import { useCallback, useEffect, useRef, useState } from "react";

/** 文件变更卡片通过请求打开 review 页面，沿用 openFileRequest 先例：TaskDetails 每个 id 消费一次；会话身份切换时清空未消费的请求。 */
export function useReviewOpenRequest(
  sessionId: string | null | undefined,
  openTree: () => void,
) {
  const [reviewOpenRequest, setReviewOpenRequest] = useState<{
    id: number;
    sessionId: string;
  } | null>(null);
  const openReviewId = useRef(0);
  const openTreeRef = useRef(openTree);
  openTreeRef.current = openTree;
  useEffect(() => {
    setReviewOpenRequest(null);
  }, [sessionId]);
  const openReview = useCallback(() => {
    if (!sessionId) return;
    setReviewOpenRequest({
      id: ++openReviewId.current,
      sessionId,
    });
    openTreeRef.current();
  }, [sessionId]);
  const onReviewOpenHandled = useCallback((id: number) => {
    setReviewOpenRequest((current) => (current?.id === id ? null : current));
  }, []);
  return { reviewOpenRequest, openReview, onReviewOpenHandled };
}
