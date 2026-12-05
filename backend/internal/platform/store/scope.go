package store

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
)

// ErrEmptyAccountScope：无账号标识的 scope 发起查询（不应发生，auth 中间件保证非空）。
var ErrEmptyAccountScope = errors.New("AccountScope 缺 account_id，拒绝执行业务表查询")

// ErrNoRows 暴露 store 边界内的空结果哨兵，避免业务域直接 import pgx。
var ErrNoRows = pgx.ErrNoRows

// Row 暴露 store 查询的最小扫描结果类型，业务域无需直接 import pgx。
type Row = pgx.Row

// Rows 暴露 store 多行查询的扫描结果类型，业务域无需直接 import pgx。
type Rows = pgx.Rows

func IsUniqueViolation(err error, constraint string) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505" &&
		(constraint == "" || pgErr.ConstraintName == constraint)
}

// identPattern：table / columns 标识符白名单（review REV-006）；
// 拦截把请求派生字符串误传进 SQL 片段位的低级错误。
var identPattern = regexp.MustCompile(`^[a-z_][a-z0-9_]*$`)

// validateIdents 校验表名与列名是标识符字面量。
func validateIdents(table string, cols ...string) error {
	if !identPattern.MatchString(table) {
		return fmt.Errorf("scoped sql: 非法表名 %q（table 必须是编译期标识符字面量）", table)
	}
	for _, col := range cols {
		if !identPattern.MatchString(strings.TrimSpace(col)) {
			return fmt.Errorf("scoped sql: 非法列名 %q（columns 必须是编译期标识符字面量）", col)
		}
	}
	return nil
}

// AccountScope 是业务表读写的唯一句柄：account_id 过滤由基座拼接，
// 域代码无法绕开（ADR-001 结构性强制，design D5）。
//
// SQL 片段契约（review REV-006）：table / columns / cond / setClause 必须是
// 编译期常量，禁止拼接任何请求派生输入——请求值一律走 args 占位符；
// table / columns 有标识符校验兜底，cond / setClause 无法机器校验，靠本契约约束。
type AccountScope struct {
	pool      *pgxpool.Pool
	runner    scopedRunner
	accountID string
}

// AccountID returns the authenticated account bound to this scope. It is
// supplied by the auth context and is never accepted from an HTTP payload.
func (sc AccountScope) AccountID() string { return sc.accountID }

type scopedRunner interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
}

// ScopeFor 是 AccountScope 的唯一构造入口：只接受 AccountContext，
// 保证账号标识来自 auth 中间件而非客户端参数。
func (s *Store) ScopeFor(ac auth.AccountContext) AccountScope {
	return AccountScope{pool: s.pool, runner: s.pool, accountID: ac.AccountID}
}

func (sc AccountScope) execRunner() scopedRunner {
	if sc.runner != nil {
		return sc.runner
	}
	return sc.pool
}

// Query 查询业务表：基座拼接 WHERE account_id = $1；
// cond 为附加条件（可空），其占位符从 $2 起编号。
func (sc AccountScope) Query(ctx context.Context, table, columns, cond string, args ...any) (pgx.Rows, error) {
	if sc.accountID == "" {
		return nil, ErrEmptyAccountScope
	}
	if err := validateIdents(table, strings.Split(columns, ",")...); err != nil {
		return nil, err
	}
	sql := fmt.Sprintf(`SELECT %s FROM %s WHERE account_id = $1`, columns, table)
	if cond != "" {
		sql += " AND (" + cond + ")"
	}
	rows, err := sc.execRunner().Query(ctx, sql, append([]any{sc.accountID}, args...)...)
	if err != nil {
		return nil, fmt.Errorf("scoped query %s: %w", table, err)
	}
	return rows, nil
}

// QueryRow 查询单行业务表：基座拼接 WHERE account_id = $1。
func (sc AccountScope) QueryRow(ctx context.Context, table, columns, cond string, args ...any) pgx.Row {
	if sc.accountID == "" {
		return errRow{err: ErrEmptyAccountScope}
	}
	if err := validateIdents(table, strings.Split(columns, ",")...); err != nil {
		return errRow{err: err}
	}
	sql := fmt.Sprintf(`SELECT %s FROM %s WHERE account_id = $1`, columns, table)
	if cond != "" {
		sql += " AND (" + cond + ")"
	}
	return sc.execRunner().QueryRow(ctx, sql, append([]any{sc.accountID}, args...)...)
}

// QueryRowForUpdate 同 QueryRow，但对命中行加 FOR UPDATE 行锁：
// 供「先锁父行、再查数改写」的同事务不变量守护使用（如客户末位身份守护），
// 只应在 WithinTx 内调用，锁随事务结束释放。
func (sc AccountScope) QueryRowForUpdate(ctx context.Context, table, columns, cond string, args ...any) pgx.Row {
	return sc.queryRowLocked(ctx, "FOR UPDATE", table, columns, cond, args...)
}

// QueryRowForShare 同 QueryRowForUpdate，但加 FOR SHARE 行锁：并发读者互不阻塞，
// 仍与改写该行的事务互斥。
func (sc AccountScope) QueryRowForShare(ctx context.Context, table, columns, cond string, args ...any) pgx.Row {
	return sc.queryRowLocked(ctx, "FOR SHARE", table, columns, cond, args...)
}

func (sc AccountScope) queryRowLocked(ctx context.Context, lock, table, columns, cond string, args ...any) pgx.Row {
	if sc.accountID == "" {
		return errRow{err: ErrEmptyAccountScope}
	}
	if err := validateIdents(table, strings.Split(columns, ",")...); err != nil {
		return errRow{err: err}
	}
	sql := fmt.Sprintf(`SELECT %s FROM %s WHERE account_id = $1`, columns, table)
	if cond != "" {
		sql += " AND (" + cond + ")"
	}
	sql += " " + lock
	return sc.execRunner().QueryRow(ctx, sql, append([]any{sc.accountID}, args...)...)
}

// QueryPage 查询业务表并在数据库侧完成排序与分页（review REV-001）：
// orderBy 必须是编译期常量的列名标识符序列（如 "created_at DESC, id DESC" 由
// 调用方拆成 [{col, desc}]），limit / offset 走占位符参数，
// 请求派生值永远进不了 SQL 片段位。
func (sc AccountScope) QueryPage(ctx context.Context, table, columns, cond string, order []OrderBy, limit, offset int, args ...any) (pgx.Rows, error) {
	if sc.accountID == "" {
		return nil, ErrEmptyAccountScope
	}
	if err := validateIdents(table, strings.Split(columns, ",")...); err != nil {
		return nil, err
	}
	orderBy, err := orderClause(table, order)
	if err != nil {
		return nil, err
	}
	if limit < 1 || offset < 0 {
		return nil, fmt.Errorf("scoped query page %s: 非法 limit=%d offset=%d", table, limit, offset)
	}
	sql := fmt.Sprintf(`SELECT %s FROM %s WHERE account_id = $1`, columns, table)
	if cond != "" {
		sql += " AND (" + cond + ")"
	}
	limitPos := len(args) + 2
	sql += fmt.Sprintf(" ORDER BY %s LIMIT $%d OFFSET $%d", orderBy, limitPos, limitPos+1)
	rows, err := sc.execRunner().Query(ctx, sql, append(append([]any{sc.accountID}, args...), limit, offset)...)
	if err != nil {
		return nil, fmt.Errorf("scoped query page %s: %w", table, err)
	}
	return rows, nil
}

// QueryTopPerKey 一次往返读出每个 key 的前 perKey 行：每个 key 走自己的有序、
// 限量扫描（unnest + LATERAL），代价以 len(keys)*perKey 为界，与单个 key 下有
// 多少行无关。结果按 keys 的顺序分组，组内按 order 排序。
func (sc AccountScope) QueryTopPerKey(ctx context.Context, table, columns, keyColumn string, keys []string, order []OrderBy, perKey int) (pgx.Rows, error) {
	if sc.accountID == "" {
		return nil, ErrEmptyAccountScope
	}
	if err := validateIdents(table, append(strings.Split(columns, ","), keyColumn)...); err != nil {
		return nil, err
	}
	orderBy, err := orderClause(table, order)
	if err != nil {
		return nil, err
	}
	if perKey < 1 {
		return nil, fmt.Errorf("scoped top per key %s: 非法 perKey=%d", table, perKey)
	}
	sql := fmt.Sprintf(`SELECT t.* FROM unnest($2::text[]) WITH ORDINALITY AS k(key, pos) CROSS JOIN LATERAL (SELECT %s FROM %s WHERE account_id = $1 AND %s = k.key ORDER BY %s LIMIT $3) t ORDER BY k.pos`, columns, table, keyColumn, orderBy)
	rows, err := sc.execRunner().Query(ctx, sql, sc.accountID, keys, perKey)
	if err != nil {
		return nil, fmt.Errorf("scoped top per key %s: %w", table, err)
	}
	return rows, nil
}

// orderClause 拼出 ORDER BY 子句；列名必须是标识符，且排序不能为空。
func orderClause(table string, order []OrderBy) (string, error) {
	if len(order) == 0 {
		return "", fmt.Errorf("scoped query page %s: 缺 order by（分页必须有稳定排序）", table)
	}
	orderCols := make([]string, 0, len(order))
	for _, o := range order {
		if !identPattern.MatchString(o.Column) {
			return "", fmt.Errorf("scoped query page %s: 非法排序列 %q", table, o.Column)
		}
		dir := "ASC"
		if o.Desc {
			dir = "DESC"
		}
		if o.NullsLast {
			dir += " NULLS LAST"
		}
		orderCols = append(orderCols, o.Column+" "+dir)
	}
	return strings.Join(orderCols, ", "), nil
}

// OrderBy 是 QueryPage 的排序项；Column 必须是编译期常量列名。
type OrderBy struct {
	Column    string
	Desc      bool
	NullsLast bool
}

const (
	AggregateCount = "count"
	AggregateMax   = "max"
	AggregateSum   = "sum"
)

// Count 返回当前账号可见的业务表行数；cond 占位符从 $2 起编号。
func (sc AccountScope) Count(ctx context.Context, table, cond string, args ...any) (int64, error) {
	if sc.accountID == "" {
		return 0, ErrEmptyAccountScope
	}
	if err := validateIdents(table); err != nil {
		return 0, err
	}
	sql := fmt.Sprintf(`SELECT count(*) FROM %s WHERE account_id = $1`, table)
	if cond != "" {
		sql += " AND (" + cond + ")"
	}
	var count int64
	if err := sc.execRunner().QueryRow(ctx, sql, append([]any{sc.accountID}, args...)...).Scan(&count); err != nil {
		return 0, fmt.Errorf("scoped count %s: %w", table, err)
	}
	return count, nil
}

// ScalarAggregate 返回当前账号 scope 内的受控标量聚合；cond 占位符从 $2 起编号。
// op 仅允许 count/max/sum，table/column 必须是标识符字面量；不支持 GROUP BY。
func (sc AccountScope) ScalarAggregate(ctx context.Context, table, op, column, cond string, args ...any) pgx.Row {
	if sc.accountID == "" {
		return errRow{err: ErrEmptyAccountScope}
	}
	if err := validateIdents(table, column); err != nil {
		return errRow{err: err}
	}
	var expr string
	switch op {
	case AggregateCount:
		expr = fmt.Sprintf("count(%s)", column)
	case AggregateMax:
		expr = fmt.Sprintf("max(%s)", column)
	case AggregateSum:
		expr = fmt.Sprintf("COALESCE(sum(%s), 0)", column)
	default:
		return errRow{err: fmt.Errorf("scoped aggregate %s: unsupported op %q", table, op)}
	}
	sql := fmt.Sprintf(`SELECT %s FROM %s WHERE account_id = $1`, expr, table)
	if cond != "" {
		sql += " AND (" + cond + ")"
	}
	return sc.execRunner().QueryRow(ctx, sql, append([]any{sc.accountID}, args...)...)
}

// GroupCount 按一列分组计数，返回「列值 → 行数」；cond 占位符从 $2 起编号。
// table/column 必须是标识符字面量；空值分组不返回。
func (sc AccountScope) GroupCount(ctx context.Context, table, column, cond string, args ...any) (map[string]int64, error) {
	if sc.accountID == "" {
		return nil, ErrEmptyAccountScope
	}
	if err := validateIdents(table, column); err != nil {
		return nil, err
	}
	sql := fmt.Sprintf(`SELECT %s, count(*) FROM %s WHERE account_id = $1 AND %s IS NOT NULL`, column, table, column)
	if cond != "" {
		sql += " AND (" + cond + ")"
	}
	sql += " GROUP BY " + column
	rows, err := sc.execRunner().Query(ctx, sql, append([]any{sc.accountID}, args...)...)
	if err != nil {
		return nil, fmt.Errorf("scoped group count %s: %w", table, err)
	}
	defer rows.Close()
	out := map[string]int64{}
	for rows.Next() {
		var key string
		var n int64
		if err := rows.Scan(&key, &n); err != nil {
			return nil, fmt.Errorf("scoped group count %s: %w", table, err)
		}
		out[key] = n
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("scoped group count %s: %w", table, err)
	}
	return out, nil
}

// Exists 判断当前账号 scope 内是否存在匹配行；cond 占位符从 $2 起编号。
func (sc AccountScope) Exists(ctx context.Context, table, cond string, args ...any) (bool, error) {
	if sc.accountID == "" {
		return false, ErrEmptyAccountScope
	}
	if err := validateIdents(table); err != nil {
		return false, err
	}
	sql := fmt.Sprintf(`SELECT EXISTS (SELECT 1 FROM %s WHERE account_id = $1`, table)
	if cond != "" {
		sql += " AND (" + cond + ")"
	}
	sql += ")"
	var exists bool
	if err := sc.execRunner().QueryRow(ctx, sql, append([]any{sc.accountID}, args...)...).Scan(&exists); err != nil {
		return false, fmt.Errorf("scoped exists %s: %w", table, err)
	}
	return exists, nil
}

// Insert 向业务表插入一行：account_id 列由基座写入，调用方不提供、也提供不了。
func (sc AccountScope) Insert(ctx context.Context, table string, cols []string, args ...any) error {
	if sc.accountID == "" {
		return ErrEmptyAccountScope
	}
	if err := validateIdents(table, cols...); err != nil {
		return err
	}
	if len(cols) != len(args) {
		return fmt.Errorf("scoped insert %s: %d columns but %d values", table, len(cols), len(args))
	}
	placeholders := make([]string, 0, len(args)+1)
	for i := range len(args) + 1 {
		placeholders = append(placeholders, fmt.Sprintf("$%d", i+1))
	}
	sql := fmt.Sprintf(`INSERT INTO %s (account_id, %s) VALUES (%s)`,
		table, strings.Join(cols, ", "), strings.Join(placeholders, ", "))
	if _, err := sc.execRunner().Exec(ctx, sql, append([]any{sc.accountID}, args...)...); err != nil {
		return fmt.Errorf("scoped insert %s: %w", table, err)
	}
	return nil
}

// maxStatementParams 是 PostgreSQL 单条语句可绑定的参数上限。
const maxStatementParams = 65535

// InsertRows 向业务表一次写入多行，account_id 由 scope 统一注入。行多时按
// 参数上限分批，每批一条语句：成批冻结的数据不必一行一次往返。
func (sc AccountScope) InsertRows(ctx context.Context, table string, cols []string, rows [][]any) error {
	if sc.accountID == "" {
		return ErrEmptyAccountScope
	}
	if err := validateIdents(table, cols...); err != nil {
		return err
	}
	if len(cols) == 0 {
		return fmt.Errorf("scoped insert rows %s: no columns", table)
	}
	for i, row := range rows {
		if len(row) != len(cols) {
			return fmt.Errorf("scoped insert rows %s: row %d has %d values for %d columns", table, i, len(row), len(cols))
		}
	}
	batch := (maxStatementParams - 1) / len(cols)
	for start := 0; start < len(rows); start += batch {
		chunk := rows[start:min(start+batch, len(rows))]
		args := make([]any, 1, 1+len(chunk)*len(cols))
		args[0] = sc.accountID
		values := make([]string, 0, len(chunk))
		placeholders := make([]string, len(cols)+1)
		placeholders[0] = "$1"
		for _, row := range chunk {
			for j := range cols {
				placeholders[j+1] = fmt.Sprintf("$%d", len(args)+j+1)
			}
			values = append(values, "("+strings.Join(placeholders, ", ")+")")
			args = append(args, row...)
		}
		sql := fmt.Sprintf(`INSERT INTO %s (account_id, %s) VALUES %s`,
			table, strings.Join(cols, ", "), strings.Join(values, ", "))
		if _, err := sc.execRunner().Exec(ctx, sql, args...); err != nil {
			return fmt.Errorf("scoped insert rows %s: %w", table, err)
		}
	}
	return nil
}

// InsertReturningID 向业务表插入一行并返回服务端生成或调用方提供的 id。
func (sc AccountScope) InsertReturningID(ctx context.Context, table string, cols []string, args ...any) (string, error) {
	if sc.accountID == "" {
		return "", ErrEmptyAccountScope
	}
	if err := validateIdents(table, cols...); err != nil {
		return "", err
	}
	if len(cols) != len(args) {
		return "", fmt.Errorf("scoped insert %s: %d columns but %d values", table, len(cols), len(args))
	}
	placeholders := make([]string, 0, len(args)+1)
	for i := range len(args) + 1 {
		placeholders = append(placeholders, fmt.Sprintf("$%d", i+1))
	}
	sql := fmt.Sprintf(`INSERT INTO %s (account_id, %s) VALUES (%s) RETURNING id`,
		table, strings.Join(cols, ", "), strings.Join(placeholders, ", "))
	var id string
	if err := sc.execRunner().QueryRow(ctx, sql, append([]any{sc.accountID}, args...)...).Scan(&id); err != nil {
		return "", fmt.Errorf("scoped insert returning id %s: %w", table, err)
	}
	return id, nil
}

// InsertOnConflictDoNothingReturning 尝试在当前账号内 claim 一行；唯一冲突返回
// ErrNoRows，且 ON CONFLICT DO NOTHING 保证事务仍可继续。
func (sc AccountScope) InsertOnConflictDoNothingReturning(
	ctx context.Context,
	table string,
	cols, conflictCols, returningCols []string,
	args ...any,
) pgx.Row {
	if sc.accountID == "" {
		return errRow{err: ErrEmptyAccountScope}
	}
	idents := make([]string, 0, len(cols)+len(conflictCols)+len(returningCols))
	idents = append(idents, cols...)
	idents = append(idents, conflictCols...)
	idents = append(idents, returningCols...)
	if err := validateIdents(table, idents...); err != nil {
		return errRow{err: err}
	}
	if len(cols) != len(args) {
		return errRow{err: fmt.Errorf("scoped insert on conflict %s: %d columns but %d values", table, len(cols), len(args))}
	}
	if len(returningCols) == 0 {
		return errRow{err: fmt.Errorf("scoped insert on conflict %s: returning columns required", table)}
	}
	if len(conflictCols) > 0 {
		hasAccountID := false
		for _, column := range conflictCols {
			if column == "account_id" {
				hasAccountID = true
				break
			}
		}
		if !hasAccountID {
			return errRow{err: fmt.Errorf("scoped insert on conflict %s: conflict target must include account_id", table)}
		}
	}
	placeholders := make([]string, 0, len(args)+1)
	for i := range len(args) + 1 {
		placeholders = append(placeholders, fmt.Sprintf("$%d", i+1))
	}
	sql := fmt.Sprintf(
		`INSERT INTO %s (account_id, %s) VALUES (%s) ON CONFLICT`,
		table,
		strings.Join(cols, ", "),
		strings.Join(placeholders, ", "),
	)
	if len(conflictCols) > 0 {
		sql += fmt.Sprintf(" (%s)", strings.Join(conflictCols, ", "))
	}
	sql += fmt.Sprintf(" DO NOTHING RETURNING %s", strings.Join(returningCols, ", "))
	return sc.execRunner().QueryRow(ctx, sql, append([]any{sc.accountID}, args...)...)
}

// Upsert inserts an account-owned row and only updates the explicitly owned columns on conflict.
func (sc AccountScope) Upsert(
	ctx context.Context,
	table string,
	cols, conflictCols, updateCols []string,
	args ...any,
) error {

	if sc.accountID == "" {
		return ErrEmptyAccountScope
	}
	idents := make([]string, 0, len(cols)+len(conflictCols)+len(updateCols))
	idents = append(idents, cols...)
	idents = append(idents, conflictCols...)
	idents = append(idents, updateCols...)
	if err := validateIdents(table, idents...); err != nil {
		return err
	}
	if len(cols) != len(args) || len(conflictCols) == 0 || len(updateCols) == 0 {
		return fmt.Errorf("scoped upsert %s: invalid columns or values", table)
	}
	hasAccountConflict := false
	for _, col := range conflictCols {
		if col == "account_id" {
			hasAccountConflict = true
			break
		}
	}
	if !hasAccountConflict {
		return fmt.Errorf("scoped upsert %s: conflict columns must include account_id", table)
	}
	placeholders := make([]string, 0, len(args)+1)
	for i := range len(args) + 1 {
		placeholders = append(placeholders, fmt.Sprintf("$%d", i+1))
	}
	updates := make([]string, 0, len(updateCols))
	for _, col := range updateCols {
		updates = append(updates, fmt.Sprintf("%s = EXCLUDED.%s", col, col))
	}
	insertCols := append([]string{"account_id"}, cols...)
	sql := fmt.Sprintf(
		"INSERT INTO %s (%s) VALUES (%s) ON CONFLICT (%s) DO UPDATE SET %s",
		table,
		strings.Join(insertCols, ", "),
		strings.Join(placeholders, ", "),
		strings.Join(conflictCols, ", "),
		strings.Join(updates, ", "),
	)
	if _, err := sc.execRunner().Exec(ctx, sql, append([]any{sc.accountID}, args...)...); err != nil {
		return fmt.Errorf("scoped upsert %s: %w", table, err)
	}
	return nil
}

// Update 更新业务表：基座拼接 WHERE account_id = $1；
// setClause 与 cond 的占位符从 $2 起统一编号。返回受影响行数。
func (sc AccountScope) Update(ctx context.Context, table, setClause, cond string, args ...any) (int64, error) {
	if sc.accountID == "" {
		return 0, ErrEmptyAccountScope
	}
	if err := validateIdents(table); err != nil {
		return 0, err
	}
	sql := fmt.Sprintf(`UPDATE %s SET %s WHERE account_id = $1`, table, setClause)
	if cond != "" {
		sql += " AND (" + cond + ")"
	}
	tag, err := sc.execRunner().Exec(ctx, sql, append([]any{sc.accountID}, args...)...)
	if err != nil {
		return 0, fmt.Errorf("scoped update %s: %w", table, err)
	}
	return tag.RowsAffected(), nil
}

// Delete 删除业务表行：基座拼接 WHERE account_id = $1；cond 占位符从 $2 起。返回受影响行数。
func (sc AccountScope) Delete(ctx context.Context, table, cond string, args ...any) (int64, error) {
	if sc.accountID == "" {
		return 0, ErrEmptyAccountScope
	}
	if err := validateIdents(table); err != nil {
		return 0, err
	}
	sql := fmt.Sprintf(`DELETE FROM %s WHERE account_id = $1`, table)
	if cond != "" {
		sql += " AND (" + cond + ")"
	}
	tag, err := sc.execRunner().Exec(ctx, sql, append([]any{sc.accountID}, args...)...)
	if err != nil {
		return 0, fmt.Errorf("scoped delete %s: %w", table, err)
	}
	return tag.RowsAffected(), nil
}

type errRow struct {
	err error
}

func (r errRow) Scan(_ ...any) error {
	return r.err
}

// IsSerializationFailure reports a confirmed PostgreSQL serialization or
// deadlock rollback (40001 / 40P01). An ambiguous COMMIT outcome is never
// treated as a confirmed rollback.
func IsSerializationFailure(err error) bool {
	if errors.Is(err, ErrCommitOutcomeUnknown) {
		return false
	}
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && (pgErr.Code == "40001" || pgErr.Code == "40P01")
}

// SQLState returns the PostgreSQL SQLSTATE code carried by err, or "" if none.
func SQLState(err error) string {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		return pgErr.Code
	}
	return ""
}

var confirmedRollbackBackoff = []time.Duration{
	25 * time.Millisecond,
	50 * time.Millisecond,
	100 * time.Millisecond,
	200 * time.Millisecond,
}

// RetryConfirmedRollback retries fn up to attempts times ONLY when fn fails
// with a confirmed PostgreSQL serialization or deadlock rollback (40001/40P01)
// and NOT ErrCommitOutcomeUnknown.
//
// Callers MUST ensure fn performs only database work inside its transaction
// with no irreversible external I/O and no outer-closure state mutation that
// would survive a rollback.
func RetryConfirmedRollback(ctx context.Context, attempts int, fn func() error) error {
	if attempts < 1 {
		attempts = 1
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	var err error
	for attempt := 0; attempt < attempts; attempt++ {
		if attempt > 0 {
			wait := confirmedRollbackBackoff[min(attempt-1, len(confirmedRollbackBackoff)-1)]
			timer := time.NewTimer(wait)
			select {
			case <-ctx.Done():
				timer.Stop()
				return ctx.Err()
			case <-timer.C:
			}
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		err = fn()
		if err == nil || errors.Is(err, ErrCommitOutcomeUnknown) || !IsSerializationFailure(err) {
			return err
		}
		if attempt+1 < attempts {
			if ctxErr := ctx.Err(); ctxErr != nil {
				return ctxErr
			}
		}
	}
	return err
}
