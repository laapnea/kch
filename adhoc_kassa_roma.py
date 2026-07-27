# ===================================================================
# Ad-hoc (задача Ромы): время на Лин. кассу / КСО / без кассового
# блока — по магазинам и 3 числа на сеть + итоговый FTE сети.
# Источник: локальный parquet-релиз data/df_full_baseline.parquet
# (копия retro_test45_d_baseline, monthly grain, МЕСЯЦ = МАЙ 2026).
# Логика chr/chr_f повторяет algo.sql s0_baseline.
#
# Кассовый блок по chrono_1:
#   лин. касса = pr 'Обслуживание на кассе' (гр. Обслуживание покупателей)
#              + pr 'Касса' (гр. Работа с денежными средствами)
#   КСО отдельно: kso_sale * 93.44 * 0.2504 (в chr операций не входит)
# Допущение: для перерывов (dr_name='fte_cnt', 245-249) admin_fte
#   посчитан по дефолтной ветке (td=2, ст.пр=2, лига base, без ДОВ),
#   т.к. adms_42_1/dov локально нет — влияет только на «без кассового
#   блока», порядок ошибки <0.1%.
# ===================================================================
import pandas as pd
import numpy as np

DATA = '/Users/arslanovaaida/Desktop/Задачи/help_meee/kch_release_2026q2/data'
MONTH_DAY = '2026-05-01'   # MONTH_FILTER: май 2026
SALES_DAYS = 31            # дней в мае
NORM_H = 180               # норма часов месяца на 1 FTE

df = pd.read_parquet(f'{DATA}/df_full_baseline.parquet')
df = df[df.day_id.astype(str) == MONTH_DAY].reset_index(drop=True)
ch = pd.read_parquet(f'{DATA}/chrono_1.parquet')

# --- фильтры algo.sql -----------------------------------------------
EXCL = {229, 237, 274, 275, 276, 277, 303,
        220, 221, 222, 260, 262, 263, 264, 265, 266, 267, 268, 269, 270, 300,
        154, 315, 318, 309, 150, 151, 163, 164, 203, 204, 271}
ch = ch[(ch.gr != 'Выпечка и кулинария') & (ch.id_op != 46) & (~ch.act_id.isin(EXCL))]

# --- chr по акту: time_sec * драйвер (case из algo.sql) --------------
zero = pd.Series(0.0, index=df.index)
d = lambda col: df[col].fillna(0)

def chr_act(r):
    a, t = r.act_id, r.time_sec
    if 142 <= a <= 210 or 242 <= a <= 249 or a in (260, 262, 263, 264, 265, 266, 267, 268, 269, 270):
        return zero
    m = {211: t*d('alco_qnty'), 216: t*d('am_cnt'),
         217: t*(d('telezh')+d('pddn')+d('trmbks')), 218: t*d('avtoriz'),
         219: 307*d('avtoriz'), 223: 10*d('avtoriz'), 224: 74*d('avtoriz'),
         225: 24*d('avtoriz'), 226: zero, 227: zero,
         228: t*d('bananas_kor'), 229: t*d('big_kupur'),
         238: t*d('corr_txn'), 250: t*d('local_qnty'),
         255: t*d('loter_sale'), 256: t*d('loyalty_txn'),
         278: t*d('prod_q'), 279: t*d('rest_assort_qnty'),
         291: t*d('sbp_txn'), 292: t*d('skoroport_qnty'),
         296: t*3*d('sku_frov_in_rest'),
         297: t*d('sku_other_in_rest')/SALES_DAYS, 298: t*d('sku_other_in_rest')/SALES_DAYS,
         299: t*d('txn_with_souvenir'),
         302: t*(d('standartkass_sale')-d('standartkass_sale_cash')-d('sbp_txn')),
         309: t*d('standartkass_vozvrat'), 310: t*d('tabak_sku_in_txn_sale'),
         311: t*(d('telezh')+d('pddn')+d('trmbks')), 312: t*d('tobaco_qnty'),
         314: t*d('txn_block_change_cnt')}
    if a in m: return m[a]
    grp = {(212, 215): 'alco_sku', (230, 231): 'cnt_site', (239, 241): 'frov_sku',
           (251, 254): 'local_sku', (257, 259): 'moroz_sku', (271, 273): 'print_cnt_auto',
           (274, 277): 'print_cnt_manual', (280, 283): 'rest_assort_sku',
           (293, 295): 'skoroport_sku', (300, 301): 'srp_cnt',
           (303, 306): 'standartkass_sale', (307, 308): 'standartkass_sale_cash',
           (313, 313): 'tobaco_sku', (315, 319): 'utilppsmd_frov_op_cnt',
           (320, 322): 'utilppsmd_op_cnt'}
    for (lo, hi), col in grp.items():
        if lo <= a <= hi: return t*d(col)
    if 232 <= a <= 236: return t*(d('cnt_site_dmp')+d('cnt_site_stellag'))
    if a == 237: return t*(d('cnt_site_hg')+d('cnt_site_bonet'))
    if 284 <= a <= 290: return pd.Series(float(t)*SALES_DAYS, index=df.index)
    if a == 261:  # сборка интернет-заказа
        return (404.42
                + 32.76*(d('ecom_qnty')/df['online_sku'].replace(0, np.nan))
                + 20.82*(d('online_sku')/df['order_cnt'].replace(0, np.nan))
                + 14.79*(d('weight_online_sku')/df['order_cnt'].replace(0, np.nan))
                + 104.34*0.16 - 338.2*0.8).fillna(404.42+104.34*0.16-338.2*0.8)*d('order_cnt')
    raise ValueError(f'нет драйвера для act_id={a}')

# матрица chr: строки-магазины, колонки-акты
chr_m = pd.DataFrame({r.act_id: chr_act(r) for r in ch.itertuples()})

# --- chr_f: share-акты и перерывы (как в algo.sql) -------------------
share = ch[(ch.dr_name == '0') |
           ((ch.dr == 'Ситуация') & (ch.gr == 'Контроль качества')) |
           (ch.act_id.isin([211, 250, 279, 292]))].act_id.tolist()
fte_cnt = ch[ch.dr_name == 'fte_cnt'].act_id.tolist()
t_sec = ch.set_index('act_id').time_sec
t_sh = ch.set_index('act_id').time_sh

chr_opsum = chr_m.drop(columns=share).sum(axis=1)          # секунды «полезных» операций
kso_chr = d('kso_sale')*93.44*0.2504                       # секунды КСО
admin_fte = (0.28 + 2*0.4)/SALES_DAYS - 0.21/SALES_DAYS    # допущение (см. шапку)
itog_fte = chr_opsum/60/60/NORM_H + kso_chr/60/60/NORM_H - admin_fte

chr_f = chr_m.copy()
for a in share:
    chr_f[a] = chr_opsum*t_sh[a]
for a in fte_cnt:
    chr_f[a] = itog_fte*t_sec[a]/2

# --- 4 числа ---------------------------------------------------------
# еком-сборка отдельным блоком, как в проде (DES online_order_clct_fte,
# КЧ71 колонка "Еком"): акты 165 (share) + 261 (сборка интернет-заказа)
kassa_acts = ch[ch.pr.isin(['Обслуживание на кассе', 'Касса'])].act_id.tolist()
ecom_acts = [a for a in (165, 260, 261, 262, 263, 264, 265, 266, 267, 268, 269, 270)
             if a in chr_f.columns]

res = pd.DataFrame({
    'whs_id': df.whs_id, 'name': df['name'],
    'lin_kassa_chas': chr_f[kassa_acts].sum(axis=1)/3600,
    'kso_chas': kso_chr/3600,
    'ecom_chas': chr_f[ecom_acts].sum(axis=1)/3600,
    'bez_kassy_chas': chr_f.drop(columns=kassa_acts+ecom_acts).sum(axis=1)/3600,
})
for c in ('lin_kassa', 'kso', 'ecom', 'bez_kassy'):
    res[f'{c}_fte'] = res[f'{c}_chas']/NORM_H

res.to_csv(f'{DATA}/kassa_whs_baseline_may2026.csv', index=False)

fte = pd.read_parquet(f'{DATA}/df_fte_baseline.parquet')

print(f'Магазинов: {len(res)}, месяц: май 2026, витрина: baseline')
print('\n--- 4 числа на все магазины (часы за месяц / FTE) ---')
for c in ('lin_kassa', 'kso', 'ecom', 'bez_kassy'):
    print(f'{c:12s}: {res[c+"_chas"].sum():>14,.0f} ч   {res[c+"_fte"].sum():>10,.1f} FTE')
print(f'\nИтоговый FTE сети (sum fte_itog3 из df_fte_baseline): {fte.fte_itog3.sum():,.1f}')
print(f'  (магазинов в df_fte: {len(fte)}, день: {fte.day_id.unique()})')
print('\nПо магазинам сохранено: data/kassa_whs_baseline_may2026.csv')
print(res.head(10).to_string(index=False))
