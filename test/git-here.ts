/**
 * git を使う試験は、git の入っていない機械では飛ばす。
 *
 * 配った先には、git の無い機械も在る（製品は、git が無ければ、作業場を比べず、戻り先は別に持つ）。
 * 一時のリポジトリを本物の git で作る試験は、そこでは確かめられない。飛ばさずに置くと、自己診断（selftest）が回す試験が、
 * 壊れていないのに落ちる（帳簿の B-101。git の見えない PATH で回して、19 ファイルの 198 本が落ちた）。
 * git の在る機械と CI では、今までどおり全部回る。
 */
import { spawnSync } from 'node:child_process';

/** この機械で、git が答えるか。 */
export const GIT_OK = spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0;

/**
 * git を使う試験（か、それを囲む describe）の 2 つ目の引数に渡す。
 * ほかの指定が在るときは、広げて足す（`{ ...onlyWithGit, timeout: 90_000 }`）。
 */
export const onlyWithGit: { skip?: string } = GIT_OK ? {} : { skip: 'この機械には git が無い' };
