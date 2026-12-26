/**
 * セッションの絶対寿命（秒）。失効時刻はログイン時に確定し、リフレッシュでは延長しない
 * （スライドさせると実質の寿命上限が IdP のリフレッシュトークン寿命に移り、寿命ポリシーの
 * 在処が 2 か所に割れる）。Cookie の maxAge と DynamoDB の TTL は必ずここから導出し、
 * 30 日を二重定義しない。
 */
export const SESSION_LIFETIME_SECONDS = 30 * 24 * 60 * 60;

/**
 * ログインを始めてから callback に戻るまでの猶予（秒）。state の TTL と、ブラウザに結び付ける
 * Cookie の maxAge の両方をここから導出する。
 */
export const LOGIN_LIFETIME_SECONDS = 10 * 60;
